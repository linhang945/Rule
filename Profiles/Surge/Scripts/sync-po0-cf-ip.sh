#!/bin/sh
# 由 Orca 定时任务或手动调用：
# 1. 分别通过 SSH 到 GL-MT3000 (root@10.10.10.2) 和 QWRT (root@10.10.10.7) 执行 /usr/bin/po0cf.sh find-ip 获取各自当前有效优选 CF IP
# 2. 更新本地 Rule 仓库里的 po0-firewall-whitelist-cf.sgmodule（按 SSID 分别解析 gl_ip / qwrt_ip 并放行对应 IP-CIDR）
# 3. 若任一 IP 发生变化，自动 git commit 并 push 到 GitHub (origin master)
#
# 用法:
#   ./sync-po0-cf-ip.sh              # 默认检查，仅在需要时扫描
#   ./sync-po0-cf-ip.sh --force      # 强制两台路由器重新扫描优选 IP
#   ./sync-po0-cf-ip.sh --force-gl   # 仅强制 GL-MT3000 重新扫描
#   ./sync-po0-cf-ip.sh --force-qwrt # 仅强制 QWRT 重新扫描

set -eu

SCRIPT_DIR=$(CDPATH= cd "$(dirname "$0")" && pwd)
REPO_DIR="${PO0_REPO_DIR:-$(cd "$SCRIPT_DIR/../../.." && pwd)}"
MODULE_REL="Profiles/Surge/Module/po0-firewall-whitelist-cf.sgmodule"
MODULE_FILE="${REPO_DIR}/${MODULE_REL}"

GL_ROUTER_SSH="${PO0_GL_ROUTER_SSH:-${PO0_ROUTER_SSH:-root@10.10.10.2}}"
GL_ROUTER_KEY="${PO0_GL_ROUTER_KEY:-${PO0_ROUTER_KEY:-$HOME/.ssh/gl_mt3000}}"
QWRT_ROUTER_SSH="${PO0_QWRT_ROUTER_SSH:-root@10.10.10.7}"
QWRT_ROUTER_KEY="${PO0_QWRT_ROUTER_KEY:-$HOME/.ssh/qwrt}"
# 严格串行：两台路由器禁止并发执行（避免共用动态白名单槽位互相挤占及触发 API 限流）
ROUTER_INTERVAL="${PO0_ROUTER_INTERVAL:-3}"
LOCK_DIR="${PO0_SYNC_LOCK_DIR:-/tmp/sync-po0-cf-ip.lock}"

cleanup_lock() {
  rm -rf "$LOCK_DIR" 2>/dev/null || true
}
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  old_pid=""
  [ -f "$LOCK_DIR/pid" ] && old_pid=$(cat "$LOCK_DIR/pid" 2>/dev/null || true)
  if [ -n "$old_pid" ] && kill -0 "$old_pid" 2>/dev/null; then
    echo "[sync-po0-cf] ⚠️ 已有同步任务正在运行 (PID ${old_pid})，禁止并发执行，本次退出。" >&2
    exit 1
  fi
  rm -rf "$LOCK_DIR" 2>/dev/null || true
  mkdir "$LOCK_DIR"
fi
printf '%s\n' "$$" > "$LOCK_DIR/pid" 2>/dev/null || true
trap cleanup_lock EXIT HUP INT TERM

GL_CMD="/usr/bin/po0cf.sh find-ip"
QWRT_CMD="/usr/bin/po0cf.sh find-ip"
case "${1:-}" in
  --force)
    GL_CMD="/usr/bin/po0cf.sh find-ip-force"
    QWRT_CMD="/usr/bin/po0cf.sh find-ip-force"
    ;;
  --force-gl)
    GL_CMD="/usr/bin/po0cf.sh find-ip-force"
    ;;
  --force-qwrt)
    QWRT_CMD="/usr/bin/po0cf.sh find-ip-force"
    ;;
  "")
    ;;
  *)
    echo "[sync-po0-cf] ❌ 未知参数: $1（支持 --force / --force-gl / --force-qwrt）" >&2
    exit 2
    ;;
esac

BASE_SSH_OPTS="-o BatchMode=yes -o IdentitiesOnly=yes -o ConnectTimeout=8 -o StrictHostKeyChecking=accept-new"

is_ipv4() {
  case "${1:-}" in
    [0-9]*.[0-9]*.[0-9]*.[0-9]*) return 0 ;;
    *) return 1 ;;
  esac
}

fetch_router_ip() {
  name="$1"
  target="$2"
  key="$3"
  cmd="$4"

  opts="$BASE_SSH_OPTS"
  if [ -f "$key" ]; then
    opts="$opts -i $key"
  fi

  echo "[sync-po0-cf] 正在通过 SSH (${name}: ${target}) 获取优选 CF IP..." >&2
  # shellcheck disable=SC2086
  out=$(ssh $opts "$target" "$cmd" | tr -d ' \r\n') || return 1
  if ! is_ipv4 "$out"; then
    echo "[sync-po0-cf] ❌ ${name} 未返回有效 IPv4，返回内容: ${out:-<空>}" >&2
    return 1
  fi
  echo "[sync-po0-cf] ${name} 返回有效 CF IP: ${out}" >&2
  printf '%s' "$out"
}

cd "$REPO_DIR"
git pull --ff-only origin master >/dev/null 2>&1 || true

OLD_GL_IP=$(sed -n '/^# CF_IP_DNS_START$/,/^# CF_IP_DNS_END$/s/.*gl_ip=\([0-9.]*\).*/\1/p' "$MODULE_FILE" | head -n 1 | tr -d ' \r\n')
OLD_QWRT_IP=$(sed -n '/^# CF_IP_DNS_START$/,/^# CF_IP_DNS_END$/s/.*qwrt_ip=\([0-9.]*\).*/\1/p' "$MODULE_FILE" | head -n 1 | tr -d ' \r\n')

FAILED=0
# 严格按路由器逐台串行执行：先完整跑完 GL-MT3000，再间隔等待后执行 QWRT，禁止并发
if NEW_GL_IP=$(fetch_router_ip "GL-MT3000" "$GL_ROUTER_SSH" "$GL_ROUTER_KEY" "$GL_CMD"); then
  :
else
  echo "[sync-po0-cf] ❌ 获取 GL-MT3000 优选 CF IP 失败" >&2
  NEW_GL_IP="$OLD_GL_IP"
  FAILED=1
fi

if [ "$ROUTER_INTERVAL" -gt 0 ] 2>/dev/null; then
  echo "[sync-po0-cf] GL-MT3000 已完成，等待 ${ROUTER_INTERVAL}s 后再执行 QWRT（严格串行）..." >&2
  sleep "$ROUTER_INTERVAL"
fi

if NEW_QWRT_IP=$(fetch_router_ip "QWRT" "$QWRT_ROUTER_SSH" "$QWRT_ROUTER_KEY" "$QWRT_CMD"); then
  :
else
  echo "[sync-po0-cf] ❌ 获取 QWRT 优选 CF IP 失败" >&2
  NEW_QWRT_IP="$OLD_QWRT_IP"
  FAILED=1
fi

if ! is_ipv4 "$NEW_GL_IP" || ! is_ipv4 "$NEW_QWRT_IP"; then
  echo "[sync-po0-cf] ❌ 缺少有效的双路由器 CF IP (GL=${NEW_GL_IP:-<空>}, QWRT=${NEW_QWRT_IP:-<空>})，中止更新。" >&2
  exit 1
fi

if [ "$OLD_GL_IP" = "$NEW_GL_IP" ] && [ "$OLD_QWRT_IP" = "$NEW_QWRT_IP" ]; then
  if [ "$FAILED" -eq 0 ]; then
    echo "[sync-po0-cf] ✅ 双路由器 CF IP 均已是最新 (GL-MT3000=${NEW_GL_IP}, QWRT=${NEW_QWRT_IP})，无需推送 GitHub。"
    exit 0
  else
    echo "[sync-po0-cf] ⚠️ 部分路由器获取失败，未变更已缓存 IP (GL-MT3000=${NEW_GL_IP}, QWRT=${NEW_QWRT_IP})。" >&2
    exit 1
  fi
fi

TODAY=$(date '+%Y.%m.%d')
python3 - "$MODULE_FILE" "$NEW_GL_IP" "$NEW_QWRT_IP" "$TODAY" <<'PY'
import re, sys

path, gl_ip, qwrt_ip, today = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
with open(path, "r", encoding="utf-8") as f:
    text = f.read()

dns_line = (
    'po0-cf-dns = type=dns,'
    'script-path=https://raw.githubusercontent.com/linhang945/Rule/master/Profiles/Surge/Scripts/po0-cf-dns.js,'
    f'argument="gl_ip={gl_ip}&qwrt_ip={qwrt_ip}&gl_ssids={{{{{{gl_ssids}}}}}}&qwrt_ssids={{{{{{qwrt_ssids}}}}}}"'
)
text, n1 = re.subn(
    r"(# CF_IP_DNS_START\n).*?(\n# CF_IP_DNS_END)",
    lambda m: f"{m.group(1)}{dns_line}{m.group(2)}",
    text,
    flags=re.S,
)

rule_ips = [gl_ip] if gl_ip == qwrt_ip else [gl_ip, qwrt_ip]
rule_block = "\n".join(f"IP-CIDR,{ip}/32,DIRECT,no-resolve" for ip in rule_ips)
text, n2 = re.subn(
    r"(# CF_IP_RULE_START\n).*?(\n# CF_IP_RULE_END)",
    lambda m: f"{m.group(1)}{rule_block}{m.group(2)}",
    text,
    flags=re.S,
)

text = re.sub(r"^#!version=.*$", f"#!version={today}", text, flags=re.M)

if n1 != 1 or n2 != 1:
    raise SystemExit(f"标记替换失败 (dns={n1}, rule={n2})")

with open(path, "w", encoding="utf-8") as f:
    f.write(text)
PY

echo "[sync-po0-cf] 已更新 ${MODULE_REL}: GL-MT3000 ${OLD_GL_IP:-<无>} -> ${NEW_GL_IP}; QWRT ${OLD_QWRT_IP:-<无>} -> ${NEW_QWRT_IP}"

cd "$REPO_DIR"
git add "$MODULE_REL"
if git diff --cached --quiet; then
  echo "[sync-po0-cf] 无 Git 变更，跳过推送。"
  exit "$FAILED"
fi

git commit -m "chore(surge): update po0 CF IPs (GL=${NEW_GL_IP}, QWRT=${NEW_QWRT_IP})"
git push origin master
echo "[sync-po0-cf] 🎉 已推送到 GitHub (linhang945/Rule)，Surge 刷新外部资源即可自动生效！"
exit "$FAILED"
