/*
 * po0 防火墙 CF 优选动态 DNS 解析脚本 (Surge type=dns)
 *
 * 按当前 Wi-Fi SSID 将 console.po0.io 解析到对应路由器的优选 Cloudflare IP：
 * - 命中 qwrt_ssids（默认 QWRT）-> 返回 qwrt_ip
 * - 命中 gl_ssids（默认 GL-MT3000,CMCC-EDU）-> 返回 gl_ip
 * - 其他网络（其他 Wi-Fi / 蜂窝 / 有线）-> 返回 {} 回退系统默认 DNS
 */

var DEFAULT_GL_SSIDS = "GL-MT3000,CMCC-EDU";
var DEFAULT_QWRT_SSIDS = "QWRT";
var DEFAULT_TTL = 5;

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
  }
  return "";
}

function parseList(raw) {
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

function isIPv4(ip) {
  return /^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(ip);
}

function getCurrentSsid() {
  try {
    return $network && $network.wifi && $network.wifi.ssid ? String($network.wifi.ssid).trim() : "";
  } catch (e) {
    return "";
  }
}

(function () {
  var ssid = getCurrentSsid();
  var glIp = getArgumentParam("gl_ip").trim();
  var qwrtIp = getArgumentParam("qwrt_ip").trim();
  var glSsids = parseList(getArgumentParam("gl_ssids") || DEFAULT_GL_SSIDS);
  var qwrtSsids = parseList(getArgumentParam("qwrt_ssids") || DEFAULT_QWRT_SSIDS);
  var ttlArg = parseInt(getArgumentParam("ttl"), 10);
  var ttl = !isNaN(ttlArg) && ttlArg >= 0 ? ttlArg : DEFAULT_TTL;

  var chosenIp = "";

  // 1. 优先精确匹配 SSID
  if (ssid) {
    if (qwrtSsids.indexOf(ssid) !== -1 && isIPv4(qwrtIp)) {
      chosenIp = qwrtIp;
    } else if (glSsids.indexOf(ssid) !== -1 && isIPv4(glIp)) {
      chosenIp = glIp;
    }
  }

  // 2. 再检查通配符 "*"
  if (!chosenIp) {
    if (qwrtSsids.indexOf("*") !== -1 && isIPv4(qwrtIp)) {
      chosenIp = qwrtIp;
    } else if (glSsids.indexOf("*") !== -1 && isIPv4(glIp)) {
      chosenIp = glIp;
    }
  }

  if (chosenIp) {
    $done({ address: chosenIp, ttl: ttl });
  } else {
    $done({});
  }
})();
