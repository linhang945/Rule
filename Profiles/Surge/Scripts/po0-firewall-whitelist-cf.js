/*
 * po0 防火墙自动加白 (按 Wi-Fi SSID 自动切换双路由器 CF 优选 / 原版双端点)
 * 兼容：Surge / Stash / Shadowrocket / Loon / Quantumult X
 *
 * 行为说明：
 * - 当当前 Wi-Fi SSID 命中模块参数 gl_ssids（默认 GL-MT3000,CMCC-EDU）或 qwrt_ssids（默认 QWRT）
 *   （或兼容旧参数 cf_ssids / 填 "*"）时：
 *     走 https://console.po0.io/modules/servers/penguin/api/firewall.php?action=add&token=<token>[&slot=N]
 *     配合 Surge [Host] console.po0.io = script:po0-cf-dns，按 SSID 分别解析到对应路由器的优选 CF 节点 IP。
 * - 其他 Wi-Fi、有线或蜂窝网络下：
 *     走原脚本逻辑：主端点 43.142.1.200/api/firewall/<token>/add，失败自动回退 124.221.69.228。
 */

var INLINE_TOKENS = "";
var INLINE_GL_SSIDS = "GL-MT3000,CMCC-EDU";
var INLINE_QWRT_SSIDS = "QWRT";
var INLINE_CF_SSIDS = "";

var API_CONSOLE = "https://console.po0.io/modules/servers/penguin/api/firewall.php";
var API_PRIMARY = "https://43.142.1.200/api/firewall/";
var API_LEGACY = "https://124.221.69.228/api/firewall/";
var STORE_PREFIX = "po0_fw_";
var TOKENS_KEY = "po0fw_tokens";
var GL_SSIDS_KEY = "po0fw_gl_ssids";
var QWRT_SSIDS_KEY = "po0fw_qwrt_ssids";
var CF_SSIDS_KEY = "po0fw_cf_ssids";
var HIST_WINDOW_MS = 24 * 3600 * 1000; // 📶 标记的记账窗口

/* ---------- 环境兼容层 ---------- */

var isQX = typeof $task !== "undefined";
var isSurgeLike = typeof $httpClient !== "undefined"; // Surge/Stash/Shadowrocket/Loon
var isLoon = typeof $loon !== "undefined";
var isStash = typeof $environment !== "undefined" && $environment && $environment["stash-version"];

function storeRead(key) {
  if (isQX) return $prefs.valueForKey(key);
  if (typeof $persistentStore !== "undefined") return $persistentStore.read(key);
  return null;
}

function storeWrite(value, key) {
  if (isQX) return $prefs.setValueForKey(value, key);
  if (typeof $persistentStore !== "undefined") return $persistentStore.write(value, key);
  return false;
}

function notify(title, subtitle, body) {
  if (isQX) $notify(title, subtitle, body);
  else if (typeof $notification !== "undefined") $notification.post(title, subtitle, body);
}

function postWhitelist(url) {
  var opts = { url: url, headers: { "Content-Type": "application/json" }, body: "" };
  return new Promise(function (resolve) {
    if (isQX) {
      opts.method = "POST";
      opts.opts = { policy: "direct", redirection: false };
      $task.fetch(opts).then(
        function (resp) {
          resolve({ body: resp.body, status: resp.statusCode });
        },
        function () {
          resolve({});
        }
      );
    } else if (isSurgeLike) {
      opts.timeout = isLoon ? 15000 : 15;
      opts["auto-redirect"] = false;
      if (isLoon) opts.node = "DIRECT";
      else if (isStash) opts.headers["X-Stash-Selected-Proxy"] = "DIRECT";
      else opts.policy = "DIRECT";

      $httpClient.post(opts, function (error, response, body) {
        resolve({ body: body, status: response && (response.status || response.statusCode) });
      });
    } else {
      resolve({});
    }
  }).catch(function () {
    return {};
  });
}

function getArgumentParam(name) {
  if (typeof $argument === "undefined" || $argument === null) return "";
  if (typeof $argument === "object") return String($argument[name] || "");
  if (typeof $argument === "string" && $argument.length > 0) {
    var arg = $argument;
    if (/^["'].*["']$/.test(arg)) arg = arg.slice(1, -1);
    if (arg.charAt(0) === "{") {
      try {
        return String(JSON.parse(arg)[name] || "");
      } catch (e) {}
    }
    var pairs = arg.split("&");
    for (var i = 0; i < pairs.length; i++) {
      var idx = pairs[i].indexOf("=");
      if (idx > 0 && pairs[i].slice(0, idx) === name) {
        var raw = pairs[i].slice(idx + 1);
        try {
          return decodeURIComponent(raw);
        } catch (e) {
          return raw;
        }
      }
    }
    if (name === "tokens" && arg.indexOf("pgnfw_") === 0) return arg;
  }
  return "";
}

function getCurrentSsid() {
  try {
    return ($network && $network.wifi && $network.wifi.ssid) ? String($network.wifi.ssid).trim() : "";
  } catch (e) {
    return "";
  }
}

function parseSsidList(raw) {
  if (!raw) return [];
  return raw
    .split(/[,|;、\r\n]+/)
    .map(function (s) {
      return s.trim();
    })
    .filter(function (s) {
      return s.length > 0;
    });
}

function getCfProfile() {
  var ssid = getCurrentSsid();
  var rawGl = getArgumentParam("gl_ssids") || storeRead(GL_SSIDS_KEY) || "";
  var rawQwrt = getArgumentParam("qwrt_ssids") || storeRead(QWRT_SSIDS_KEY) || "";
  var rawLegacy = getArgumentParam("cf_ssids") || storeRead(CF_SSIDS_KEY) || INLINE_CF_SSIDS || "";

  if (!rawGl && !rawQwrt && !rawLegacy) {
    rawGl = INLINE_GL_SSIDS;
    rawQwrt = INLINE_QWRT_SSIDS;
  }

  var qwrtList = parseSsidList(rawQwrt);
  var glList = parseSsidList(rawGl);
  var legacyList = parseSsidList(rawLegacy);

  if (ssid) {
    if (qwrtList.indexOf(ssid) !== -1) return "qwrt";
    if (glList.indexOf(ssid) !== -1) return "gl";
    if (legacyList.indexOf(ssid) !== -1) return "cf";
  }

  if (qwrtList.indexOf("*") !== -1) return "qwrt";
  if (glList.indexOf("*") !== -1) return "gl";
  if (legacyList.indexOf("*") !== -1) return "cf";
  return "";
}

function onCellular() {
  try {
    var iface =
      ($network.v4 && $network.v4.primaryInterface) ||
      ($network.v6 && $network.v6.primaryInterface) ||
      "";
    return iface.indexOf("pdp_ip") === 0;
  } catch (e) {
    return false;
  }
}

function finish(title, content, allOk) {
  if (isQX) {
    $done();
    return;
  }
  $done({
    title: title,
    content: content,
    icon: allOk ? "checkmark.shield" : "exclamationmark.shield",
    "icon-color": allOk ? "#34C759" : "#FF3B30",
  });
}

/* ---------- 业务逻辑 ---------- */

function sameC24(a, b) {
  if (!a || !b) return false;
  a = String(a);
  b = String(b);
  if (a === b) return true;
  if (a.slice(-3) !== "/24" && b.slice(-3) !== "/24") return false;
  var pa = a.replace("/24", "").split(".");
  var pb = b.replace("/24", "").split(".");
  return (
    pa.length === 4 && pb.length === 4 && pa[0] === pb[0] && pa[1] === pb[1] && pa[2] === pb[2]
  );
}

function readHistory(key) {
  try {
    var h = JSON.parse(storeRead(key) || "[]");
    var cutoff = Date.now() - HIST_WINDOW_MS;
    return h.filter(function (e) {
      return e.ts > cutoff;
    });
  } catch (e) {
    return [];
  }
}

function apiCallCf(token, slot) {
  var url = API_CONSOLE + "?action=add&token=" + encodeURIComponent(token);
  if (slot !== null) url += "&slot=" + encodeURIComponent(slot);
  return postWhitelist(url).then(function (response) {
    var first = parseWhitelistResponse(response, slot);
    if (!first.retryable) return first;
    return postWhitelist(url).then(function (retryResp) {
      return parseWhitelistResponse(retryResp, slot);
    });
  });
}

function apiCallDefault(token, slot) {
  var path = encodeURIComponent(token) + "/add";
  if (slot !== null) path += "?slot=" + encodeURIComponent(slot);
  return postWhitelist(API_PRIMARY + path).then(function (response) {
    var primary = parseWhitelistResponse(response, slot);
    if (!primary.retryable) return primary;
    return postWhitelist(API_LEGACY + path).then(function (response) {
      var legacy = parseWhitelistResponse(response, slot);
      if (legacy.retryable) legacy.error = "新版 API " + primary.error + " / 旧版 API " + legacy.error;
      return legacy;
    });
  });
}

function apiCall(token, slot, useCf) {
  return useCf ? apiCallCf(token, slot) : apiCallDefault(token, slot);
}

function parseWhitelistResponse(response, slot) {
  var status = Number(response.status);
  if (!status) return { error: "连接失败", retryable: true };
  if (status === 403 && slot !== null) {
    return { error: "槽位冲突或请求被拒绝，请在控制台检查槽位和 token" };
  }
  if (status === 429) return { error: "请求太频繁，请稍后重试" };

  var data = null;
  try {
    data = JSON.parse(response.body);
  } catch (e) {}
  if (status < 200 || status >= 300) {
    return {
      error: "请求失败（HTTP " + status + "）",
      retryable: (status >= 300 && status < 400) || status === 408 || status >= 500 ||
        ((status === 400 || status === 404) && !data),
    };
  }
  if (!data || typeof data.enabled !== "boolean" || (data.enabled && !Array.isArray(data.whitelist))) {
    return { error: "响应格式异常", retryable: true };
  }

  var entries = Array.isArray(data.whitelist) ? data.whitelist : [];
  var slotOf = Object.create(null);
  var whitelist = [];
  entries.forEach(function (entry) {
    var ip = typeof entry === "string" ? entry : entry && entry.ip;
    if (typeof ip !== "string") return;
    whitelist.push(ip);
    if (entry.slot !== null && entry.slot !== undefined) slotOf[ip] = entry.slot;
  });
  return {
    enabled: data.enabled,
    whitelist: whitelist,
    slotOf: slotOf,
    currentIp: data.currentIp,
    limit: data.limit,
    applied: data.enabled && whitelist.some(function (ip) {
      return sameC24(ip, data.currentIp);
    }),
  };
}

function ensureWhitelisted(item, index, useCf) {
  var kvState = STORE_PREFIX + index;
  var kvHist = STORE_PREFIX + "hist_" + index;
  var cellular = onCellular();
  var ctx = { kvState: kvState, kvHist: kvHist, slot: item.slot };

  return apiCall(item.token, item.slot, useCf).then(function (st) {
    if (st.applied) {
      var hist = readHistory(kvHist);
      var last = hist.length ? hist[hist.length - 1] : null;
      if (!last || last.ip !== st.currentIp) {
        hist.push({ ip: st.currentIp, src: cellular ? "cell" : "fixed", ts: Date.now() });
        storeWrite(JSON.stringify(hist.slice(-10)), kvHist);
      }
    }
    ctx.st = st;
    return ctx;
  });
}

function describe(index, ctx) {
  var st = ctx.st;
  var pin = ctx.slot !== null && ctx.slot !== undefined && ctx.slot !== "" ? " 📌" + ctx.slot : "";
  var head = "#" + (index + 1) + pin + " ";
  if (st.error) return head + "❌ " + st.error;
  if (st.enabled === false) return head + "⚠️ 防火墙未启用";
  if (!st.applied) return head + "❌ 加白未生效 " + st.whitelist.length + "/" + st.limit;

  var hist = readHistory(ctx.kvHist);
  var cellIps = {};
  hist.forEach(function (e) {
    if (e.src === "cell") cellIps[e.ip] = true;
  });
  var slotOf = st.slotOf || {};
  var ips = st.whitelist
    .map(function (ip) {
      var slotTag = slotOf[ip] !== undefined ? " 📌" + slotOf[ip] : "";
      return ip + slotTag + (cellIps[ip] ? " 📶" : "") + (sameC24(ip, st.currentIp) ? " ←" : "");
    })
    .join("\n    ");
  return head + "✅ " + st.whitelist.length + "/" + st.limit + "\n    " + ips;
}

var cfProfile = getCfProfile();
var useCfMode = cfProfile.length > 0;
var tokens = (getArgumentParam("tokens") || storeRead(TOKENS_KEY) || INLINE_TOKENS || "")
  .split(/[,|;、\s]+/)
  .map(function (s) {
    return s.trim();
  })
  .filter(function (s) {
    return s.indexOf("pgnfw_") === 0;
  })
  .map(function (s) {
    var at = s.indexOf("@");
    if (at === -1) return { token: s, slot: null };
    var n = parseInt(s.slice(at + 1), 10);
    return { token: s.slice(0, at), slot: isNaN(n) ? null : n };
  });

if (tokens.length === 0) {
  notify(
    "po0 防火墙加白",
    "未配置 token",
    "模块参数 tokens / 存储 key po0fw_tokens / 脚本内 INLINE_TOKENS 三选一填入 pgnfw_ token"
  );
  finish("po0 加白：未配置 token", "请填入 pgnfw_ token，多个用 | 分割", false);
} else {
  Promise.all(
    tokens.map(function (t, i) {
      return ensureWhitelisted(t, i, useCfMode);
    })
  ).then(function (results) {
    var okCount = 0;
    var exitIp = "?";
    var lines = [];
    var changed = false;

    for (var i = 0; i < results.length; i++) {
      var st = results[i].st;
      if (st.applied) okCount++;
      if (st.currentIp) exitIp = st.currentIp;
      lines.push(describe(i, results[i]));

      var state = (st.currentIp || "?") + "|" + (st.applied ? "1" : "0") + "|" + (cfProfile || "std");
      if (storeRead(results[i].kvState) !== state) {
        storeWrite(state, results[i].kvState);
        changed = true;
      }
    }

    var allOk = okCount === results.length;
    var modeTag =
      cfProfile === "gl"
        ? " [CF:GL]"
        : cfProfile === "qwrt"
        ? " [CF:QWRT]"
        : cfProfile
        ? " [CF]"
        : "";
    var title =
      "po0 加白" + modeTag + " " + okCount + "/" + results.length + " · 出口 " + exitIp + (onCellular() ? " 📶" : "");
    var content = lines.join("\n");

    if (changed) {
      notify("po0 防火墙加白", title, content);
    }
    finish(title, content, allOk);
  });
}
