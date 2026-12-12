#!/bin/sh
# 卸载 cockpit-samba-manager（不会改动 /etc/samba/smb.conf，也不会卸掉 samba 软件包）
set -eu

DEST="/usr/share/cockpit/samba-manager"
LIBDIR="/usr/local/libexec/samba-manager"

if [ "$(id -u)" -ne 0 ]; then
    echo "请用 root 执行：sudo $0" >&2
    exit 1
fi

rm -rf "${DEST}" "${LIBDIR}"
echo "已移除 Cockpit 模块与后端脚本。"
echo "smb.conf 未被修改；历史备份在 /var/backups/samba-manager/（如需要可自行删除）。"
echo "如需彻底移除 Samba：apt-get remove --purge samba"
