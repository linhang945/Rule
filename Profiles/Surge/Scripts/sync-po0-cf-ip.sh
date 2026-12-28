#!/bin/sh
# 由 Orca 定时任务或手动调用：
# 1. SSH 到 GL-MT3000 (root@10.10.10.2) 执行 /usr/bin/po0cf.sh find-ip 获取当前有效优选 CF IP
# 2. 更新本地 Rule 仓库里的 po0-firewall-whitelist-cf.sgmodule
# 3. 若 IP 发生变化，自动 git commit 并 push 到 GitHub (origin master)
#
# 用法:
#   ./sync-po0-cf-ip.sh              # 默认检查，仅在需要时扫描
#   ./sync-po0-cf-ip.sh --force      # 强制路由器重新扫描优选 IP

set -eu

SCRIPT_DIR=$(CDPATH= cd "$(dirname "$0")" && pwd)
REPO_DIR="${PO0_REPO_DIR:-$(cd "$SCRIPT_DIR/../../.." && pwd)}"
MODULE_REL="Profiles/Surge/Module/po0-firewall-whitelist-cf.sgmodule"
MODULE_FILE="${REPO_DIR}/${MODULE_REL}"
ROUTER_SSH="${PO0_ROUTER_SSH:-root@10.10.10.2}"
ROUTER_KEY="${PO0_ROUTER_KEY:-$HOME/.ssh/gl_mt3000}"

REMOTE_CMD="/usr/bin/po0cf.sh find-ip"
if [ "${1:-}" = "--force" ]; then
  REMOTE_CMD="/usr/bin/po0cf.sh find-ip-force"
fi

SSH_OPTS="-o BatchMode=yes -o IdentitiesOnly=yes -o ConnectTimeout=8 -o StrictHostKeyChecking=accept-new"
if [ -f "$ROUTER_KEY" ]; then
  SSH_OPTS="$SSH_OPTS -i $ROUTER_KEY"
fi

cd "$REPO_DIR"
git pull --ff-only origin master >/dev/null 2>&1 || true

echo "[sync-po0-cf] 正在通过 SSH (${ROUTER_SSH}) 获取优选 CF IP..."
# shellcheck disable=SC2086
NEW_IP=$(ssh $SSH_OPTS "$ROUTER_SSH" "$REMOTE_CMD" | tr -d ' \r\n')

case "$NEW_IP" in
  [0-9]*.[0-9]*.[0-9]*.[0-9]*) ;;
  *)
    echo "[sync-po0-cf] ❌ 未获取到有效 IPv4，返回内容: ${NEW_IP:-<空>}" >&2
    exit 1
    ;;
esac

echo "[sync-po0-cf] 路由器返回有效 CF IP: ${NEW_IP}"

OLD_IP=$(sed -n '/^# CF_IP_HOST_START$/,/^# CF_IP_HOST_END$/s/^console\.po0\.io = //p' "$MODULE_FILE" | head -n 1 | tr -d ' \r\n')
if [ "$OLD_IP" = "$NEW_IP" ]; then
  echo "[sync-po0-cf] ✅ 模块内 CF IP 已是最新 (${NEW_IP})，无需推送 GitHub。"
  exit 0
fi

TODAY=$(date '+%Y.%m.%d')
python3 - "$MODULE_FILE" "$NEW_IP" "$TODAY" <<'PY'
import re, sys
path, new_ip, today = sys.argv[1], sys.argv[2], sys.argv[3]
with open(path, "r", encoding="utf-8") as f:
    text = f.read()

text, n1 = re.subn(
    r"(# CF_IP_HOST_START\n)console\.po0\.io = [^\n]+(\n# CF_IP_HOST_END)",
    rf"\g<1>console.po0.io = {new_ip}\g<2>",
    text,
)
text, n2 = re.subn(
    r"(# CF_IP_RULE_START\n)IP-CIDR,[^,\n]+/32,DIRECT,no-resolve(\n# CF_IP_RULE_END)",
    rf"\g<1>IP-CIDR,{new_ip}/32,DIRECT,no-resolve\g<2>",
    text,
)
text = re.sub(r"^#!version=.*$", f"#!version={today}", text, flags=re.M)

if n1 != 1 or n2 != 1:
    raise SystemExit(f"标记替换失败 (host={n1}, rule={n2})")

with open(path, "w", encoding="utf-8") as f:
    f.write(text)
PY

echo "[sync-po0-cf] 已更新 ${MODULE_REL}: ${OLD_IP:-<无>} -> ${NEW_IP}"

cd "$REPO_DIR"
git add "$MODULE_REL"
if git diff --cached --quiet; then
  echo "[sync-po0-cf] 无 Git 变更，跳过推送。"
  exit 0
fi

git commit -m "chore(surge): update po0 CF IP to ${NEW_IP}"
git push origin master
echo "[sync-po0-cf] 🎉 已推送到 GitHub (linhang945/Rule)，Surge 刷新外部资源即可自动生效！"
