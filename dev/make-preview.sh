#!/bin/sh
# 生成离线界面预览（仅开发用）：把 cockpit.js 换成假数据，并关闭过渡动画方便截图
set -eu
cd "$(dirname "$0")"
sed -e 's|<script src="../base1/cockpit.js"></script>|<script src="cockpit-mock.js"></script>|' \
    -e 's|href="style.css"|href="../style.css"|' \
    -e 's|src="app.js"|src="../app.js"|' \
    ../index.html > preview.html
python3 - <<'PY'
import pathlib

APP = '<script src="../app.js"></script>'
p = pathlib.Path("preview.html")
s = p.read_text()
NOANI = ('<style>*,*::before,*::after{transition:none!important;animation:none!important}'
         'html{background:#f2f2f2}'
         'html[data-color-mode="dark"]{background:#151515}</style>\n</head>')
s = s.replace("</head>", NOANI, 1)
p.write_text(s)


def variant(name, extra):
    """在 app.js 之后追加一段驱动脚本，把界面点进某个状态，方便截图。"""
    pathlib.Path(name).write_text(s.replace(APP, APP + "\n<script>\n" + extra + "\n</script>", 1))


variant("preview-modal.html", """
window.addEventListener("load", function () {
  setTimeout(function () { document.getElementById("btn-add-share").click(); }, 300);
});
""")

variant("preview-share-users.html", """
window.addEventListener("load", function () {
  setTimeout(function () {
    var rows = document.querySelectorAll("#shares-body tr");
    var target = null;
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].cells[0].textContent.trim() === "docs") { target = rows[i]; }
    }
    var edit = (target || rows[1] || rows[0]).querySelector(".btn");
    if (edit) { edit.click(); }
  }, 400);
});
""")

variant("preview-accounts.html", """
window.addEventListener("load", function () {
  setTimeout(function () { document.getElementById("btn-accounts").click(); }, 300);
});
""")

variant("preview-accounts-edit.html", """
window.addEventListener("load", function () {
  setTimeout(function () {
    document.getElementById("btn-accounts").click();
    setTimeout(function () {
      var buttons = document.querySelectorAll("#account-body .row-actions .btn");
      if (buttons.length) { buttons[0].click(); }
    }, 900);
  }, 300);
});
""")

variant("preview-server.html", """
window.addEventListener("load", function () {
  setTimeout(function () { document.getElementById("tab-btn-server").click(); }, 400);
});
""")

pathlib.Path("preview-dark.html").write_text(
    s.replace('<html lang="zh-CN">', '<html lang="zh-CN" data-color-mode="dark">'))
PY
echo "预览文件已生成：preview.html / preview-server.html / preview-modal.html / preview-share-users.html / preview-accounts.html / preview-accounts-edit.html / preview-dark.html"