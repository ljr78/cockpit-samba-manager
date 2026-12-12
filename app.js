/* Samba 共享 — Cockpit 前端逻辑 */
(function () {
    "use strict";

    var HELPER = "/usr/local/libexec/samba-manager/samba-helper";
    var POLL_INTERVAL = 20000;
    var SNAPSHOT_CACHE_KEY = "samba-manager:snapshot:v1";  // 上次的状态快照，用来秒开页面

    var state = null;        // 最近一次后端快照
    var baseline = null;     // 服务器设置表单的初始值，用于判断“未保存”
    var editingName = null;  // 正在编辑的共享名，null 表示新建
    var pathAuto = true;      // 目录路径是否跟随共享名自动填写
    var shareUsers = [];      // 打开共享弹窗时读到的本地账号
    var USER_CACHE_TTL = 60000;
    var userCache = { users: null, at: 0, pending: null };  // 本机账号列表缓存，避免每次开弹窗都重读
    var userPerms = {};       // 用户名 -> ""（无权限）/ "ro"（只读）/ "rw"（读写）
    var busy = false;
    var toastTimer = null;
    var pollTimer = null;
    var showTab = null;       // 切换子标签（由 bind() 里注册）

    var STATE_TEXT = {
        active: "运行中",
        inactive: "已停止",
        failed: "启动失败",
        activating: "启动中",
        deactivating: "停止中",
        unmanaged: "未接管",
        unknown: "未知"
    };

    function $(id) { return document.getElementById(id); }

    function stateText(value) {
        return STATE_TEXT[value] || value || "未知";
    }

    function setText(node, value) {
        node.textContent = value === null || value === undefined ? "" : String(value);
    }

    /* ------------------------------------------------------------------ */
    /* 后端调用                                                            */
    /* ------------------------------------------------------------------ */

    function backend(command, payload) {
        return new Promise(function (resolve, reject) {
            var proc;
            try {
                proc = cockpit.spawn([HELPER, command], { superuser: "require", err: "message" });
            } catch (error) {
                reject(new Error(String(error)));
                return;
            }
            if (payload !== undefined) {
                proc.input(JSON.stringify(payload));
            }
            proc.then(function (output) {
                var data;
                try {
                    data = JSON.parse(output);
                } catch (error) {
                    reject(new Error("后端返回了非 JSON 内容：" + String(output).slice(0, 200)));
                    return;
                }
                if (data.ok === false) {
                    reject(new Error(data.error || "操作失败"));
                    return;
                }
                resolve(data);
            }, function (error) {
                reject(new Error((error && error.message) || String(error)));
            });
        });
    }

    /* ------------------------------------------------------------------ */
    /* 提示                                                                */
    /* ------------------------------------------------------------------ */

    function toast(message, isError) {
        var node = $("toast");
        setText(node, message);
        node.className = isError ? "toast toast-error" : "toast";
        node.hidden = false;
        if (toastTimer) { window.clearTimeout(toastTimer); }
        toastTimer = window.setTimeout(function () { node.hidden = true; }, isError ? 6000 : 3200);
    }

    function showAlert(message, kind) {
        var node = $("alert");
        if (!message) { node.hidden = true; return; }
        setText(node, message);
        node.className = "alert alert-" + (kind || "info");
        node.hidden = false;
    }

    /* ------------------------------------------------------------------ */
    /* 渲染                                                                */
    /* ------------------------------------------------------------------ */

    function render(data, fillGlobal) {
        state = data;

        var versionTag = $("app-version");
        if (data.module_version) {
            setText(versionTag, "v" + data.module_version);
            versionTag.hidden = false;
        } else {
            versionTag.hidden = true;
        }

        var badge = $("state-badge");
        var cls = "badge ";
        if (!data.installed) {
            cls += "badge-muted";
        } else if (data.running) {
            cls += "badge-ok";
        } else if (data.services.smbd.active === "failed") {
            cls += "badge-danger";
        } else {
            cls += "badge-warn";
        }
        badge.className = cls;
        setText(badge, data.installed ? data.state_text : "Samba 未安装");

        var parts = [];
        if (data.installed) {
            parts.push("Samba " + (data.version || "?"));
            parts.push("smbd " + stateText(data.services.smbd.active) +
                " · nmbd " + stateText(data.services.nmbd.active));
        } else {
            parts.push("未检测到 smbd，可一键安装");
        }
        if (data.conf_path) { parts.push(data.conf_path); }
        setText($("subtitle"), parts.join(" · "));

        $("install-card").hidden = !!data.installed;
        if (!data.installed && showTab) { showTab("server"); }
        $("global-card").hidden = !data.installed;
        $("wsd-card").hidden = !data.installed;
        $("shares-card").hidden = !data.installed;

        var startBtn = $("btn-start");
        var stopBtn = $("btn-stop");
        var restartBtn = $("btn-restart");
        startBtn.disabled = !data.installed || data.running || !data.systemd;
        stopBtn.disabled = !data.installed || !data.running || !data.systemd;
        restartBtn.disabled = !data.installed || !data.systemd;

        if (fillGlobal) { fillGlobalForm(data.global); }
        renderShares(data);
        renderStatus(data);
    }

    function fillGlobalForm(global) {
        $("f-netbios").value = global.netbios_name || "";
        $("f-workgroup").value = global.workgroup || "";
        $("f-serverstring").value = global.server_string || "";
        $("f-anonymous").checked = !!global.anonymous;
        $("f-local-master").checked = global.local_master !== false;
        $("f-preferred-master").checked = !!global.preferred_master;
        $("f-os-level").value = global.os_level === undefined || global.os_level === null ? 20 : global.os_level;
        $("f-wins-support").checked = !!global.wins_support;
        baseline = readGlobalForm();
        updateDirtyHint();
    }

    function readGlobalForm() {
        var osLevel = $("f-os-level").value.trim();
        return {
            netbios_name: $("f-netbios").value.trim(),
            workgroup: $("f-workgroup").value.trim(),
            server_string: $("f-serverstring").value.trim(),
            anonymous: $("f-anonymous").checked,
            local_master: $("f-local-master").checked,
            preferred_master: $("f-preferred-master").checked,
            os_level: osLevel === "" ? null : Number(osLevel),
            wins_support: $("f-wins-support").checked
        };
    }

    function isGlobalDirty() {
        if (!baseline) { return false; }
        var now = readGlobalForm();
        return now.netbios_name !== baseline.netbios_name ||
            now.workgroup !== baseline.workgroup ||
            now.server_string !== baseline.server_string ||
            now.anonymous !== baseline.anonymous ||
            now.local_master !== baseline.local_master ||
            now.preferred_master !== baseline.preferred_master ||
            now.os_level !== baseline.os_level ||
            now.wins_support !== baseline.wins_support;
    }

    function updateDirtyHint() {
        $("global-dirty").hidden = !isGlobalDirty();
    }

    function renderShares(data) {
        var tbody = $("shares-body");
        tbody.textContent = "";
        var shares = data.shares || [];
        $("shares-empty").hidden = shares.length > 0;
        $("shares-table").hidden = shares.length === 0;

        shares.forEach(function (share) {
            var row = document.createElement("tr");

            var nameCell = document.createElement("td");
            var nameLine = document.createElement("div");
            nameLine.className = "share-name";
            setText(nameLine, share.name);
            nameCell.appendChild(nameLine);
            if (!share.exists) {
                var warn = document.createElement("small");
                warn.className = "tag tag-no";
                setText(warn, "目录不存在");
                nameCell.appendChild(warn);
            }
            row.appendChild(nameCell);

            var pathCell = document.createElement("td");
            var pathLine = document.createElement("div");
            pathLine.className = "share-path";
            setText(pathLine, share.path);
            pathCell.appendChild(pathLine);
            row.appendChild(pathCell);

            var permCell = document.createElement("td");
            var perm = document.createElement("span");
            perm.className = "tag " + (share.read_only ? "" : "tag-yes");
            setText(perm, share.read_only ? "只读" : "读写");
            permCell.appendChild(perm);
            row.appendChild(permCell);

            var guestCell = document.createElement("td");
            var guest = document.createElement("span");
            guest.className = "tag " + (share.guest_ok ? "tag-yes" : "tag-no");
            setText(guest, share.guest_ok ? "允许" : "禁止");
            guestCell.appendChild(guest);
            row.appendChild(guestCell);

            var usersCell = document.createElement("td");
            var roCount = (share.users_ro || []).length;
            var rwCount = (share.users_rw || []).length;
            var groups = share.user_groups || [];
            var guestRead = share.user_mode === "guest_read";
            if (roCount === 0 && rwCount === 0 && groups.length === 0) {
                var allTag = document.createElement("span");
                allTag.className = "tag";
                setText(allTag, "全部用户");
                usersCell.appendChild(allTag);
            } else {
                var countTag = document.createElement("span");
                countTag.className = "tag " + (rwCount ? "tag-yes" : "");
                setText(countTag, guestRead ? "匿名只读" : (roCount + rwCount) + " 人");
                usersCell.appendChild(countTag);
                var detail = document.createElement("span");
                detail.className = "user-summary";
                var bits = [];
                if (rwCount) { bits.push(guestRead ? rwCount + " 人可写" : rwCount + " 读写"); }
                if (roCount && !guestRead) { bits.push(roCount + " 只读"); }
                if (groups.length) { bits.push(groups.join(" ")); }
                setText(detail, bits.join(" · "));
                usersCell.appendChild(detail);
            }
            row.appendChild(usersCell);

            var commentCell = document.createElement("td");
            commentCell.className = "muted";
            setText(commentCell, share.comment || "—");
            row.appendChild(commentCell);

            var actionCell = document.createElement("td");
            actionCell.className = "col-actions";
            actionCell.appendChild(buildActions(share));
            row.appendChild(actionCell);

            tbody.appendChild(row);
        });
    }

    function buildActions(share) {
        var wrap = document.createElement("span");
        wrap.className = "row-actions";

        var edit = document.createElement("button");
        edit.type = "button";
        edit.className = "btn btn-plain btn-small";
        setText(edit, "编辑");
        edit.addEventListener("click", function () { openShareDialog(share); });
        wrap.appendChild(edit);

        var remove = document.createElement("button");
        remove.type = "button";
        remove.className = "btn btn-plain btn-small";
        setText(remove, "删除");
        remove.addEventListener("click", function () {
            wrap.textContent = "";
            var confirm = document.createElement("button");
            confirm.type = "button";
            confirm.className = "btn btn-danger btn-small";
            setText(confirm, "确认删除");
            confirm.addEventListener("click", function () { deleteShare(share.name); });
            var cancel = document.createElement("button");
            cancel.type = "button";
            cancel.className = "btn btn-plain btn-small";
            setText(cancel, "取消");
            cancel.addEventListener("click", function () { renderShares(state); });
            wrap.appendChild(confirm);
            wrap.appendChild(cancel);
        });
        wrap.appendChild(remove);
        return wrap;
    }

    function renderStatus(data) {
        var grid = $("status-grid");
        grid.textContent = "";

        function item(key, value, extra) {
            var box = document.createElement("div");
            box.className = "status-item";
            var k = document.createElement("div");
            k.className = "k";
            setText(k, key);
            box.appendChild(k);
            var v = document.createElement("div");
            v.className = "v";
            if (value instanceof Node) { v.appendChild(value); } else { setText(v, value); }
            box.appendChild(v);
            if (extra) { box.appendChild(extra); }
            grid.appendChild(box);
            return box;
        }

        function serviceValue(name) {
            var svc = data.services[name] || { active: "unknown", enabled: "unknown" };
            var wrap = document.createElement("span");
            var tag = document.createElement("span");
            var ok = svc.active === "active";
            tag.className = "tag " + (ok ? "tag-yes" : "tag-no");
            setText(tag, stateText(svc.active));
            wrap.appendChild(tag);
            var auto = document.createElement("small");
            auto.className = "muted";
            var enabled = svc.enabled === "enabled";
            setText(auto, "　开机自启：" + (enabled ? "是" : svc.enabled === "unknown" ? "未知" : "否"));
            wrap.appendChild(auto);
            return wrap;
        }

        item("smbd（文件服务）", serviceValue("smbd"));
        item("nmbd（名称浏览）", serviceValue("nmbd"));
        if (!data.systemd) {
            item("服务管理", "未检测到 systemd，需手动 systemctl 启停");
        }
        item("已连接客户端", data.sessions === null ? "—" : data.sessions + " 个会话");

        var check = data.check || {};
        var checkText = check.ok === null ? "未安装 testparm" : check.ok ? "通过" : "存在问题";
        var checkNode = document.createElement("div");
        setText(checkNode, checkText);
        if (check.messages && check.messages.length) {
            var detail = document.createElement("small");
            detail.className = "muted";
            setText(detail, "　" + check.messages[0]);
            checkNode.appendChild(detail);
        }
        item("配置校验", checkNode);

        setText($("config-summary"), "配置文件 " + (data.conf_path || "/etc/samba/smb.conf"));
    }

    function loadConfig() {
        var box = $("config-text");
        setText(box, "正在读取…");
        backend("config.show", {}).then(function (result) {
            setText(box, result.text || "");
        }, function (error) {
            setText(box, error.message);
        });
    }

    /* ------------------------------------------------------------------ */
    /* 交互                                                                */
    /* ------------------------------------------------------------------ */

    function readSnapshotCache() {
        try {
            var raw = window.localStorage.getItem(SNAPSHOT_CACHE_KEY);
            if (!raw) { return null; }
            var data = JSON.parse(raw);
            return data && data.global && data.shares ? data : null;
        } catch (error) {
            return null;
        }
    }

    function writeSnapshotCache(data) {
        try {
            window.localStorage.setItem(SNAPSHOT_CACHE_KEY, JSON.stringify(data));
        } catch (error) {
            /* 隐私模式或配额满时忽略，不影响功能 */
        }
    }

    function setBusy(value) {
        busy = value;
        document.body.style.cursor = value ? "progress" : "";
    }

    function fetchUsers() {
        if (userCache.users && Date.now() - userCache.at < USER_CACHE_TTL) {
            return Promise.resolve(userCache.users);
        }
        if (userCache.pending) { return userCache.pending; }
        userCache.pending = backend("users.list").then(function (data) {
            userCache.pending = null;
            userCache.users = data.users || [];
            userCache.at = Date.now();
            return userCache.users;
        }, function (error) {
            userCache.pending = null;
            throw error;
        });
        return userCache.pending;
    }

    function sameUsers(a, b) {
        if (a.length !== b.length) { return false; }
        for (var i = 0; i < a.length; i++) {
            if (a[i].name !== b[i].name || !!a[i].in_samba !== !!b[i].in_samba) { return false; }
        }
        return true;
    }

    function load(options) {
        var opts = options || {};
        if (busy) { return Promise.resolve(); }
        setBusy(true);
        if (!opts.quiet) { showAlert(""); }
        return backend("status").then(function (data) {
            setBusy(false);
            var dirty = isGlobalDirty();
            render(data, !dirty);
            if (!dirty) { writeSnapshotCache(data); }
        }, function (error) {
            setBusy(false);
            showAlert("读取状态失败：" + error.message, "error");
        });
    }

    function handleResult(result) {
        if (result.status) {
            render(result.status, !isGlobalDirty() || !baseline);
        }
        if (result.warnings && result.warnings.length) {
            toast(result.warnings.join("；"), true);
        } else {
            toast(result.message || "已保存");
        }
    }

    function handleError(error) {
        setBusy(false);
        toast(error.message, true);
        showAlert(error.message, "error");
    }

    function runAction(promise, afterSuccess) {
        if (busy) { return; }
        setBusy(true);
        showAlert("");
        promise.then(function (result) {
            setBusy(false);
            if (afterSuccess) { afterSuccess(result); }
            handleResult(result);
        }, function (error) {
            handleError(error);
        });
    }

    function serviceAction(action) {
        runAction(backend("service", { action: action }));
    }

    function deleteShare(name) {
        runAction(backend("share.delete", { name: name }));
    }

    /* ------------------------------------------------------------------ */
    /* Samba 账号与密码                                                    */
    /* ------------------------------------------------------------------ */

    var accountUsers = [];
    var pwEditing = null;    // { name, create }，表示某一行正在输入密码

    function accountError(message) {
        var node = $("account-error");
        setText(node, message || "");
        node.hidden = !message;
    }

    function openAccounts() {
        pwEditing = null;
        accountError("");
        $("account-modal").hidden = false;
        loadAccounts();
    }

    function closeAccounts() {
        $("account-modal").hidden = true;
        pwEditing = null;
    }

    function loadAccounts() {
        if (userCache.users) {
            accountUsers = userCache.users;
            renderAccounts();
            fetchUsers().then(function (users) {
                if (sameUsers(accountUsers, users)) { return; }
                accountUsers = users;
                renderAccounts();
            }, function () {});
            return;
        }

        var tbody = $("account-body");
        tbody.textContent = "";
        var row = document.createElement("tr");
        var cell = document.createElement("td");
        cell.colSpan = 4;
        cell.className = "muted";
        setText(cell, "正在读取本机账号…");
        row.appendChild(cell);
        tbody.appendChild(row);

        fetchUsers().then(function (users) {
            accountUsers = users;
            renderAccounts();
        }, function (error) {
            accountUsers = [];
            renderAccounts();
            accountError("读取账号失败：" + error.message);
        });
    }

    function renderAccounts() {
        var tbody = $("account-body");
        tbody.textContent = "";

        if (accountUsers.length === 0) {
            var empty = document.createElement("tr");
            var cell = document.createElement("td");
            cell.colSpan = 4;
            cell.className = "muted";
            setText(cell, "没有找到可用的本地账号。请先在系统里 useradd 创建账号。");
            empty.appendChild(cell);
            tbody.appendChild(empty);
            return;
        }

        accountUsers.forEach(function (user) {
            var row = document.createElement("tr");

            var nameCell = document.createElement("td");
            var nameLine = document.createElement("div");
            nameLine.className = "share-name";
            setText(nameLine, user.name);
            nameCell.appendChild(nameLine);
            if (user.gecos) {
                var note = document.createElement("span");
                note.className = "account-note";
                setText(note, user.gecos);
                nameCell.appendChild(note);
            }
            if (user.missing_system_user) {
                var warn = document.createElement("span");
                warn.className = "tag tag-no";
                setText(warn, "系统账号已删除");
                nameCell.appendChild(warn);
            }
            row.appendChild(nameCell);

            var uidCell = document.createElement("td");
            uidCell.className = "muted";
            setText(uidCell, user.uid === null || user.uid === undefined ? "—" : user.uid);
            row.appendChild(uidCell);

            var statusCell = document.createElement("td");
            var status = document.createElement("span");
            status.className = "tag " + (user.in_samba ? "tag-yes" : "");
            setText(status, user.in_samba ? "已添加" : "未添加");
            statusCell.appendChild(status);
            row.appendChild(statusCell);

            var actionCell = document.createElement("td");
            actionCell.className = "col-actions";
            actionCell.appendChild(accountActions(user));
            row.appendChild(actionCell);

            tbody.appendChild(row);

            if (pwEditing && pwEditing.name === user.name) {
                var pwRow = document.createElement("tr");
                pwRow.className = "pw-row";
                var pwCell = document.createElement("td");
                pwCell.colSpan = 4;
                pwCell.appendChild(passwordForm(user));
                pwRow.appendChild(pwCell);
                tbody.appendChild(pwRow);
            }
        });
    }

    function accountActions(user) {
        var wrap = document.createElement("span");
        wrap.className = "row-actions";

        var setButton = document.createElement("button");
        setButton.type = "button";
        setButton.className = "btn btn-plain btn-small";
        setText(setButton, user.in_samba ? "修改密码" : "添加到 Samba");
        setButton.addEventListener("click", function () {
            accountError("");
            pwEditing = { name: user.name, create: !user.in_samba };
            renderAccounts();
        });
        wrap.appendChild(setButton);

        if (user.in_samba) {
            var removeButton = document.createElement("button");
            removeButton.type = "button";
            removeButton.className = "btn btn-plain btn-small";
            setText(removeButton, "移除");
            removeButton.addEventListener("click", function () {
                wrap.textContent = "";
                var confirmButton = document.createElement("button");
                confirmButton.type = "button";
                confirmButton.className = "btn btn-danger btn-small";
                setText(confirmButton, "确认移除");
                confirmButton.addEventListener("click", function () {
                    confirmButton.disabled = true;
                    backend("user.delete", { user: user.name }).then(function (result) {
                        accountUsers = result.users || [];
                        userCache.users = accountUsers;
                        userCache.at = Date.now();
                        accountError("");
                        renderAccounts();
                        toast(result.message);
                    }, function (error) {
                        confirmButton.disabled = false;
                        accountError(error.message);
                    });
                });
                var cancelButton = document.createElement("button");
                cancelButton.type = "button";
                cancelButton.className = "btn btn-plain btn-small";
                setText(cancelButton, "取消");
                cancelButton.addEventListener("click", function () { renderAccounts(); });
                wrap.appendChild(confirmButton);
                wrap.appendChild(cancelButton);
            });
            wrap.appendChild(removeButton);
        }

        return wrap;
    }

    function passwordForm(user) {
        var wrap = document.createElement("div");
        wrap.className = "pw-form";

        var label = document.createElement("span");
        label.className = "pw-label";
        setText(label, (user.in_samba ? "修改 " : "为 ") + user.name + (user.in_samba ? " 的 Samba 密码" : " 设置 Samba 密码"));
        wrap.appendChild(label);

        var first = document.createElement("input");
        first.type = "password";
        first.className = "pw-input";
        first.placeholder = "新密码";
        first.autocomplete = "new-password";
        first.spellcheck = false;

        var second = document.createElement("input");
        second.type = "password";
        second.className = "pw-input";
        second.placeholder = "再输一次";
        second.autocomplete = "new-password";
        second.spellcheck = false;

        var saveButton = document.createElement("button");
        saveButton.type = "button";
        saveButton.className = "btn btn-primary btn-small";
        setText(saveButton, "保存");

        var cancelButton = document.createElement("button");
        cancelButton.type = "button";
        cancelButton.className = "btn btn-plain btn-small";
        setText(cancelButton, "取消");
        cancelButton.addEventListener("click", function () {
            pwEditing = null;
            accountError("");
            renderAccounts();
        });

        function submit() {
            var value = first.value;
            if (value.length < 6) { accountError("密码至少 6 位"); first.focus(); return; }
            if (value !== second.value) { accountError("两次输入的密码不一致"); second.focus(); return; }
            saveButton.disabled = true;
            cancelButton.disabled = true;
            setText(saveButton, "保存中…");
            var isCreate = !!(pwEditing && pwEditing.create);
            backend("user.save", { user: user.name, password: value, create: isCreate }).then(function (result) {
                accountUsers = result.users || [];
                userCache.users = accountUsers;
                userCache.at = Date.now();
                pwEditing = null;
                accountError("");
                renderAccounts();
                toast(result.message);
            }, function (error) {
                saveButton.disabled = false;
                cancelButton.disabled = false;
                setText(saveButton, "保存");
                accountError(error.message);
            });
        }

        saveButton.addEventListener("click", submit);
        second.addEventListener("keydown", function (event) {
            if (event.key === "Enter") { event.preventDefault(); submit(); }
        });

        var hint = document.createElement("span");
        hint.className = "pw-hint";
        setText(hint, "至少 6 位，只影响 Samba 访问");

        wrap.appendChild(first);
        wrap.appendChild(second);
        wrap.appendChild(saveButton);
        wrap.appendChild(cancelButton);
        wrap.appendChild(hint);
        window.setTimeout(function () { first.focus(); }, 0);
        return wrap;
    }

    function openShareDialog(share) {
        editingName = share ? share.name : null;
        setText($("modal-title"), share ? "编辑共享" : "添加共享");
        $("s-name").value = share ? share.name : "";
        $("s-path").value = share ? share.path : "/";
        $("s-path-suggest").hidden = true;
        $("s-comment").value = share ? share.comment : "";
        $("s-readonly").checked = share ? !!share.read_only : true;
        $("s-guest").checked = share ? !!share.guest_ok : !!(state && state.global.anonymous);
        $("s-browse").checked = share ? !!share.browseable : true;
        $("s-createdir").checked = !share;
        pathAuto = !share;

        userPerms = {};
        (share && share.users_ro ? share.users_ro : []).forEach(function (name) { userPerms[name] = "ro"; });
        (share && share.users_rw ? share.users_rw : []).forEach(function (name) { userPerms[name] = "rw"; });
        syncShareFlags();
        loadShareUsers();
        $("modal-error").hidden = true;
        $("modal").hidden = false;
        $("s-name").focus();
    }

    function loadShareUsers() {
        var box = $("s-users");
        if (userCache.users) {
            // 账号列表已经预热过，直接画出来，后台再确认一次
            shareUsers = userCache.users;
            renderUserPerms();
            fetchUsers().then(function (users) {
                if (sameUsers(shareUsers, users)) { return; }
                shareUsers = users;
                renderUserPerms();
            }, function () {});
            return;
        }

        box.textContent = "";
        var placeholder = document.createElement("div");
        placeholder.className = "user-empty";
        setText(placeholder, "正在读取本机账号…");
        box.appendChild(placeholder);

        fetchUsers().then(function (users) {
            shareUsers = users;
            renderUserPerms();
        }, function (error) {
            shareUsers = [];
            box.textContent = "";
            var fail = document.createElement("div");
            fail.className = "user-empty";
            setText(fail, "读取本机账号失败：" + error.message);
            box.appendChild(fail);
        });
    }

    function renderUserPerms() {
        var box = $("s-users");
        box.textContent = "";

        if (shareUsers.length === 0) {
            var empty = document.createElement("div");
            empty.className = "user-empty";
            setText(empty, "没有可用的本地账号");
            box.appendChild(empty);
            return;
        }

        var modes = [
            { value: "", label: "无权限" },
            { value: "ro", label: "只读" },
            { value: "rw", label: "读写" }
        ];

        var visible = shareUsers.filter(function (user) {
            return user.in_samba || userPerms[user.name];
        });
        if (visible.length === 0) {
            var none = document.createElement("div");
            none.className = "user-empty";
            setText(none, "还没有账号加入 Samba。先在右上角「修改 Samba 密码」里添加，再回来分配权限。");
            box.appendChild(none);
            return;
        }

        shareUsers.forEach(function (user) {
            // 没加入 Samba 的系统账号不参与授权；但已经写进本共享规则的仍要显示，方便改回或移除
            if (!user.in_samba && !userPerms[user.name]) { return; }
            var row = document.createElement("div");
            row.className = "user-row";

            var nameWrap = document.createElement("span");
            nameWrap.className = "user-name";
            var nameText = document.createElement("span");
            setText(nameText, user.name);
            nameWrap.appendChild(nameText);
            if (user.gecos) {
                var gecos = document.createElement("small");
                setText(gecos, user.gecos);
                nameWrap.appendChild(gecos);
            }
            if (!user.in_samba) {
                var tag = document.createElement("small");
                setText(tag, "未设 Samba 密码");
                nameWrap.appendChild(tag);
            }
            row.appendChild(nameWrap);

            var flags = document.createElement("span");
            flags.className = "user-flags";
            modes.forEach(function (mode) {
                var button = document.createElement("button");
                button.type = "button";
                button.className = "seg-btn" + ((userPerms[user.name] || "") === mode.value ? " active" : "");
                setText(button, mode.label);
                button.addEventListener("click", function () {
                    if (mode.value) {
                        userPerms[user.name] = mode.value;
                    } else {
                        delete userPerms[user.name];
                    }
                    var siblings = flags.querySelectorAll(".seg-btn");
                    for (var i = 0; i < siblings.length; i++) {
                        siblings[i].className = "seg-btn";
                    }
                    button.className = "seg-btn active";
                    syncShareFlags();
                });
                flags.appendChild(button);
            });
            row.appendChild(flags);

            box.appendChild(row);
        });
    }

    // 名单模式的界面联动：一旦指定了用户，「只读」总开关锁定为开
    function syncShareFlags() {
        var listMode = Object.keys(userPerms).length > 0;
        var readOnly = $("s-readonly");
        if (listMode) { readOnly.checked = true; }
        readOnly.disabled = listMode;
    }

    function collectUserPerms() {
        var readOnly = [];
        var readWrite = [];
        Object.keys(userPerms).forEach(function (name) {
            if (userPerms[name] === "rw") { readWrite.push(name); }
            else if (userPerms[name] === "ro") { readOnly.push(name); }
        });
        return { users_ro: readOnly, users_rw: readWrite };
    }

    function closeShareDialog() {
        $("modal").hidden = true;
        $("s-path-suggest").hidden = true;
        editingName = null;
    }

    function submitShare(event) {
        event.preventDefault();
        var payload = {
            mode: editingName ? "update" : "create",
            original: editingName || "",
            name: $("s-name").value.trim(),
            path: $("s-path").value.trim(),
            comment: $("s-comment").value.trim(),
            read_only: $("s-readonly").checked,
            guest_ok: $("s-guest").checked,
            browseable: $("s-browse").checked,
            create_dir: $("s-createdir").checked
        };
        var perms = collectUserPerms();
        payload.users_ro = perms.users_ro;
        payload.users_rw = perms.users_rw;
        if (!payload.name) { showFormError("请填写共享名"); return; }
        if (/[\[\]=\/"\\,;*?<>|]/.test(payload.name)) {
            showFormError("共享名不能包含 [ ] = / \" \\ , ; * ? < > | 这些字符");
            return;
        }
        if (payload.name.length > 64) { showFormError("共享名最长 64 个字符"); return; }
        if (!payload.path) { showFormError("请填写目录路径"); return; }
        if (busy) { return; }
        var saveButton = $("btn-save-share");
        showFormError("");
        setBusy(true);
        saveButton.disabled = true;
        backend("share.save", payload).then(function (result) {
            setBusy(false);
            saveButton.disabled = false;
            closeShareDialog();
            handleResult(result);
        }, function (error) {
            setBusy(false);
            saveButton.disabled = false;
            showFormError(error.message);
        });
    }

    function showFormError(message) {
        var node = $("modal-error");
        setText(node, message || "");
        node.hidden = !message;
    }

    function saveGlobal() {
        var payload = readGlobalForm();
        if (!payload.netbios_name) { toast("请填写服务器名称", true); return; }
        if (!payload.workgroup) { toast("请填写工作组", true); return; }
        if (payload.os_level === null || !isFinite(payload.os_level) ||
                payload.os_level < 0 || payload.os_level > 255) {
            toast("OS 级别需为 0 到 255 的整数", true);
            return;
        }
        runAction(backend("global.save", payload), function (result) {
            // 保存成功后以服务器返回的值为新的基准，避免继续显示「有未保存的修改」
            if (result && result.status && result.status.global) {
                fillGlobalForm(result.status.global);
            } else {
                baseline = readGlobalForm();
                updateDirtyHint();
            }
        });
    }

    /* ------------------------------------------------------------------ */
    /* Windows 网络发现（WSD 广播）                                        */
    /* ------------------------------------------------------------------ */

    var wsdBusy = false;

    function applyWsdStatus(wsd) {
        var badge = $("wsd-badge");
        var toggle = $("f-wsd");
        if (!wsd) { return; }
        toggle.checked = !!(wsd.active || (wsd.enabled && wsd.installed));
        toggle.disabled = wsdBusy || !wsd.systemd;
        if (!wsd.systemd) {
            badge.className = "badge badge-muted";
            setText(badge, "无 systemd");
        } else if (!wsd.installed) {
            badge.className = "badge badge-muted";
            setText(badge, "未安装");
        } else if (wsd.active) {
            badge.className = "badge badge-ok";
            setText(badge, "广播中");
        } else if (wsd.enabled) {
            badge.className = "badge badge-warn";
            setText(badge, "已启用未运行");
        } else {
            badge.className = "badge badge-muted";
            setText(badge, "未启用");
        }
    }

    function loadWsd() {
        backend("wsd.status").then(function (result) {
            applyWsdStatus(result.wsd);
        }, function () {
            var badge = $("wsd-badge");
            badge.className = "badge badge-muted";
            setText(badge, "未知");
        });
    }

    function saveWsd() {
        var want = $("f-wsd").checked;
        wsdBusy = true;
        $("f-wsd").disabled = true;
        var promise = backend("wsd.save", { enabled: want });
        promise.then(function () {
            wsdBusy = false;
            loadWsd();
        }, function () {
            wsdBusy = false;
            $("f-wsd").checked = !want;
            $("f-wsd").disabled = false;
        });
        runAction(promise, function () {});
    }

    function bind() {
        $("s-guest").addEventListener("change", syncShareFlags);
        $("btn-refresh").addEventListener("click", function () { load(); });
        $("btn-start").addEventListener("click", function () { serviceAction("start"); });
        $("btn-stop").addEventListener("click", function () { serviceAction("stop"); });
        $("btn-restart").addEventListener("click", function () { serviceAction("restart"); });
        $("btn-install").addEventListener("click", function () {
            runAction(backend("install", {}));
            toast("正在安装 Samba，请稍候…");
        });
        $("btn-save-global").addEventListener("click", saveGlobal);
        $("f-wsd").addEventListener("change", saveWsd);
        $("btn-reset-global").addEventListener("click", function () {
            if (baseline) { fillGlobalForm(baseline); }
        });
        $("btn-add-share").addEventListener("click", function () { openShareDialog(null); });
        $("btn-accounts").addEventListener("click", openAccounts);
        $("btn-account-close").addEventListener("click", closeAccounts);
        $("account-modal").addEventListener("click", function (event) {
            if (event.target === $("account-modal")) { closeAccounts(); }
        });
        $("btn-cancel").addEventListener("click", closeShareDialog);
        $("share-form").addEventListener("submit", submitShare);
        $("modal").addEventListener("click", function (event) {
            if (event.target === $("modal")) { closeShareDialog(); }
        });
        document.addEventListener("keydown", function (event) {
            if (event.key !== "Escape") { return; }
            if (!$("account-modal").hidden) { closeAccounts(); return; }
            if (!$("modal").hidden) { closeShareDialog(); }
        });

        $("s-name").addEventListener("input", function () {
            if (!pathAuto) { return; }
            var base = (state && state.default_share_root) || "/srv/samba";
            // 汉字直接作为目录名，只去掉空白和非法字符
            var slug = $("s-name").value.trim().replace(/[\[\]=\/"\\,;*?<>|\s]+/g, "");
            $("s-path").value = slug ? base + "/" + slug : base + "/";
        });
        // 服务器名称 / 工作组：只接受字母、数字、下划线、短横线，首字符必须是字母或数字，最长 15 个字符。
        // maxlength 对中文输入法组合上屏的内容不生效，所以在这里按字符白名单实时过滤：中文等非法字符根本打不进去。
        (function () {
            var ALLOWED = /[^A-Za-z0-9_-]/g;
            ["f-netbios", "f-workgroup"].forEach(function (id) {
                var input = $(id);
                var composing = false;
                var sanitize = function () {
                    var raw = input.value;
                    var next = raw.replace(ALLOWED, "").replace(/^[^A-Za-z0-9]+/, "").slice(0, 15);
                    if (next === raw) { return; }
                    var caret = 0;
                    try {
                        var upto = raw.slice(0, input.selectionStart == null ? raw.length : input.selectionStart);
                        caret = Math.min(upto.replace(ALLOWED, "").length, next.length);
                    } catch (e) { caret = next.length; }
                    input.value = next;
                    try { input.setSelectionRange(caret, caret); } catch (e) {}
                };
                input.addEventListener("compositionstart", function () { composing = true; });
                input.addEventListener("compositionend", function () { composing = false; sanitize(); });
                input.addEventListener("input", function () { if (!composing) { sanitize(); } });
                input.addEventListener("keyup", function () { if (!composing) { sanitize(); } });
                input.addEventListener("paste", function () { window.setTimeout(sanitize, 0); });
                input.addEventListener("blur", sanitize);
            });
        })();

        (function () {
            var pages = { shares: $("tab-page-shares"), server: $("tab-page-server") };
            var buttons = { shares: $("tab-btn-shares"), server: $("tab-btn-server") };

            showTab = function (name) {
                Object.keys(pages).forEach(function (key) {
                    var on = key === name;
                    pages[key].hidden = !on;
                    buttons[key].classList.toggle("is-active", on);
                    buttons[key].setAttribute("aria-selected", on ? "true" : "false");
                });
                try { window.localStorage.setItem("samba-manager-tab", name); } catch (e) { /* 忽略 */ }
            };

            Object.keys(buttons).forEach(function (key) {
                buttons[key].addEventListener("click", function () { showTab(key); });
            });

            var saved = null;
            try { saved = window.localStorage.getItem("samba-manager-tab"); } catch (e) { saved = null; }
            showTab(saved === "server" ? "server" : "shares");
        })();

        $("config-box").addEventListener("toggle", function () {
            if ($("config-box").open) { loadConfig(); }
        });

        $("s-path").addEventListener("input", function () { pathAuto = false; });

        // 目录路径：点开输入框就列子目录，可以一层层点进去
        (function () {
            var input = $("s-path");
            var panel = $("s-path-suggest");
            var timer = null;
            var active = -1;
            var skipFocusLoad = false;

            function hide() { panel.hidden = true; active = -1; }

            function goto(dir) {
                input.value = dir === "/" ? "/" : dir + "/";
                pathAuto = false;
                skipFocusLoad = true;
                load();
                input.focus();
                window.setTimeout(function () { skipFocusLoad = false; }, 0);
            }

            function choose(dir) {
                input.value = dir;
                pathAuto = false;
                hide();
                input.focus();
            }

            function render(data) {
                active = -1;
                panel.textContent = "";

                var head = document.createElement("div");
                head.className = "suggest-head";
                setText(head, "目录 " + data.dir);
                panel.appendChild(head);

                if (data.dir !== "/") {
                    var up = document.createElement("button");
                    up.type = "button";
                    up.className = "suggest-item suggest-up";
                    setText(up, "↑ 上一级 " + data.parent);
                    up.addEventListener("click", function () { goto(data.parent); });
                    panel.appendChild(up);
                }

                var count = 0;
                (data.entries || []).forEach(function (entry) {
                    var item = document.createElement("button");
                    item.type = "button";
                    item.className = "suggest-item";
                    setText(item, entry.name);
                    item.addEventListener("click", function () { goto(entry.path); });
                    panel.appendChild(item);
                    count += 1;
                });

                if (!count) {
                    var none = document.createElement("div");
                    none.className = "suggest-empty";
                    setText(none, "没有子目录");
                    panel.appendChild(none);
                }

                var ok = document.createElement("button");
                ok.type = "button";
                ok.className = "suggest-item suggest-ok";
                setText(ok, "使用 " + data.dir);
                ok.addEventListener("click", function () { choose(data.dir); });
                panel.appendChild(ok);

                panel.hidden = false;
            }

            function fail(message) {
                panel.textContent = "";
                var row = document.createElement("div");
                row.className = "suggest-empty";
                setText(row, message);
                panel.appendChild(row);
                panel.hidden = false;
            }

            function load() {
                var query = input.value.trim() || "/";
                backend("dirs.list", { path: query }).then(render, function (error) {
                    fail(error.message);
                });
            }

            input.addEventListener("focus", function () { if (!skipFocusLoad) { load(); } });
            input.addEventListener("input", function () {
                window.clearTimeout(timer);
                timer = window.setTimeout(load, 180);
            });
            input.addEventListener("keydown", function (event) {
                if (panel.hidden) { return; }
                var items = panel.querySelectorAll(".suggest-item");
                if (!items.length) { return; }
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault();
                    active = event.key === "ArrowDown"
                        ? Math.min(active + 1, items.length - 1)
                        : Math.max(active - 1, 0);
                    for (var i = 0; i < items.length; i++) {
                        items[i].classList.toggle("active", i === active);
                    }
                } else if (event.key === "Enter" && active >= 0) {
                    event.preventDefault();
                    items[active].click();
                } else if (event.key === "Escape") {
                    // 只收起下拉，别让 document 上的 Esc 把共享弹窗也关掉
                    event.preventDefault();
                    event.stopPropagation();
                    hide();
                }
            });

            document.addEventListener("mousedown", function (event) {
                if (panel.hidden) { return; }
                if (panel.contains(event.target) || event.target === input) { return; }
                hide();
            });
        })();

        ["f-netbios", "f-workgroup", "f-serverstring", "f-anonymous",
         "f-local-master", "f-preferred-master", "f-os-level", "f-wins-support"].forEach(function (id) {
            $(id).addEventListener("input", updateDirtyHint);
            $(id).addEventListener("change", updateDirtyHint);
        });
    }

    function startPolling() {
        if (pollTimer) { window.clearInterval(pollTimer); }
        pollTimer = window.setInterval(function () {
            if (document.hidden || busy || !$("modal").hidden || !$("account-modal").hidden) { return; }
            load({ quiet: true });
        }, POLL_INTERVAL);
    }

    bind();
    // 先用上次的快照把界面画出来，再向后端确认，避免每次都先看到空白
    var cachedSnapshot = readSnapshotCache();
    if (cachedSnapshot) { render(cachedSnapshot, true); }
    load();
    startPolling();
    // WSD 开关的状态只查一次，不跟着轮询走
    window.setTimeout(function () { loadWsd(); }, 600);
    // 空闲时先把本机账号读进来，之后打开弹窗就是秒开
    window.setTimeout(function () {
        fetchUsers().catch(function () {});
    }, 900);
})();
