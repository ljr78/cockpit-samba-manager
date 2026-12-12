#!/bin/sh
# cockpit-samba-manager 安装脚本（Debian / Ubuntu）
set -eu

NAME="samba-manager"
DEST="/usr/share/cockpit/${NAME}"
LIBDIR="/usr/local/libexec/samba-manager"
SRC=$(cd "$(dirname "$0")" && pwd)
WITH_SAMBA=1
WITH_SERVICE=1

for arg in "$@"; do
    case "$arg" in
        --no-samba) WITH_SAMBA=0 ;;
        --no-service) WITH_SERVICE=0 ;;
        -h|--help)
            echo "用法: sudo ./install.sh [--no-samba] [--no-service]"
            echo "  --no-samba    不自动 apt 安装 samba 软件包"
            echo "  --no-service  安装后不启用/启动 smbd、nmbd"
            exit 0
            ;;
    esac
done

if [ "$(id -u)" -ne 0 ]; then
    echo "请用 root 执行：sudo $0" >&2
    exit 1
fi

echo "==> 检查运行环境"
if [ ! -d /usr/share/cockpit ]; then
    echo "警告：没有找到 /usr/share/cockpit，请先安装 Cockpit（apt install cockpit）" >&2
fi

if ! command -v python3 >/dev/null 2>&1; then
    echo "==> 安装 python3"
    DEBIAN_FRONTEND=noninteractive apt-get install -y python3
fi

if ! command -v setfacl >/dev/null 2>&1; then
    echo "==> 安装 acl（按用户授权目录写权限需要 setfacl）"
    DEBIAN_FRONTEND=noninteractive apt-get install -y acl || true
fi

if [ "$WITH_SAMBA" -eq 1 ] && ! command -v smbd >/dev/null 2>&1; then
    echo "==> 安装 Samba"
    DEBIAN_FRONTEND=noninteractive apt-get install -y samba || {
        DEBIAN_FRONTEND=noninteractive apt-get update
        DEBIAN_FRONTEND=noninteractive apt-get install -y samba
    }
fi

echo "==> 部署 Cockpit 模块到 ${DEST}"
install -d -m 755 "${DEST}"
install -m 644 "${SRC}/manifest.json" "${DEST}/manifest.json"
install -m 644 "${SRC}/index.html"    "${DEST}/index.html"
install -m 644 "${SRC}/app.js"        "${DEST}/app.js"
install -m 644 "${SRC}/style.css"     "${DEST}/style.css"

echo "==> 部署后端助手到 ${LIBDIR}"
install -d -m 755 "${LIBDIR}"
install -m 755 "${SRC}/backend/samba-helper" "${LIBDIR}/samba-helper"

if [ "$WITH_SERVICE" -eq 1 ] && [ -d /run/systemd/system ]; then
    if command -v smbd >/dev/null 2>&1; then
        echo "==> 启用并启动 smbd / nmbd"
        systemctl enable --now smbd nmbd || echo "警告：smbd/nmbd 启动失败，稍后可在 Cockpit 页面里重试"
    fi
else
    echo "提示：未检测到 systemd，跳过服务启用"
fi

if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
    echo "提示：检测到 ufw 已启用，如需局域网访问请执行：ufw allow Samba"
fi

IP=$(hostname -I 2>/dev/null | awk '{print $1}')
echo ""
echo "安装完成。打开 Cockpit 后左侧菜单会出现「Samba 共享」："
echo "    https://${IP:-<服务器IP>}:9090"
echo ""
echo "说明：页面通过 Cockpit 的管理员权限（sudo）执行操作，首次保存时会提示授权。"
