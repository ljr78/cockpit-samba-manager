#!/bin/sh
# 把模块打成 deb 包：dist/cockpit-samba-manager_<版本>_all.deb
set -eu

SRC=$(cd "$(dirname "$0")/.." && pwd)
VERSION=1.8.2
PKGNAME="cockpit-samba-manager"
OUTDIR="${SRC}/dist"
STAGE=$(mktemp -d)
trap 'rm -rf "${STAGE}"' EXIT

mkdir -p "${STAGE}/DEBIAN" \
         "${STAGE}/usr/share/cockpit/samba-manager" \
         "${STAGE}/usr/local/libexec/samba-manager" \
         "${STAGE}/usr/share/doc/${PKGNAME}"

install -m 644 "${SRC}/manifest.json" "${SRC}/index.html" "${SRC}/app.js" "${SRC}/style.css" \
    "${STAGE}/usr/share/cockpit/samba-manager/"
install -m 755 "${SRC}/backend/samba-helper" "${STAGE}/usr/local/libexec/samba-manager/samba-helper"
install -m 644 "${SRC}/README.md" "${STAGE}/usr/share/doc/${PKGNAME}/README.md"

cat > "${STAGE}/DEBIAN/control" <<CTRL
Package: ${PKGNAME}
Version: ${VERSION}
Section: admin
Priority: optional
Architecture: all
Depends: cockpit (>= 246), python3, samba, acl
Installed-Size: 120
Maintainer: local <root@localhost>
Description: Cockpit 模块：图形化管理 Samba 文件共享
 在 Cockpit 界面中设置 Samba 的服务器名称、工作组、匿名访问与共享目录，
 可按用户分配只读/读写权限、管理 Samba 账号密码，
 并可启动、停止、重启 smbd/nmbd 及查看服务状态。
CTRL

cat > "${STAGE}/DEBIAN/postinst" <<'POST'
#!/bin/sh
set -e
if [ -d /run/systemd/system ] && command -v systemctl >/dev/null 2>&1; then
    systemctl enable --now smbd nmbd >/dev/null 2>&1 || true
fi
exit 0
POST
chmod 755 "${STAGE}/DEBIAN/postinst"

mkdir -p "${OUTDIR}"
DEB="${OUTDIR}/${PKGNAME}_${VERSION}_all.deb"
dpkg-deb --root-owner-group -Zgzip -b "${STAGE}" "${DEB}" >/dev/null
echo "已生成：${DEB}"
