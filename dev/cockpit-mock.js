/* 演示用 cockpit 模拟层：不连接后端，返回假数据，仅用于本地预览界面。 */
(function () {
    "use strict";

    var snapshot = {
        ok: true,
        installed: true,
        version: "4.17.12-Debian",
        module_version: "1.8.2",
        conf_path: "/etc/samba/smb.conf",
        hostname: "debian-fs",
        systemd: true,
        global: {
            netbios_name: "FILESERVER",
            workgroup: "OFFICE",
            server_string: "部门文件服务器",
            anonymous: true,
            security: "user",
            map_to_guest: "Bad User",
            local_master: true,
            preferred_master: true,
            os_level: 65,
            wins_support: true
        },
        wsd: {
            installed: true,
            active: true,
            enabled: true,
            systemd: true,
            name: "FILESERVER",
            workgroup: "OFFICE"
        },
        shares: [
            {
                name: "公共资料", path: "/srv/samba/公共资料", comment: "公共盘，所有人可读写（中文共享名）",
                read_only: false, guest_ok: true, browseable: true,
                valid_users: "", users_ro: [], users_rw: [], user_groups: [], user_mode: "open", exists: true, writable: true
            },
            {
                name: "tech", path: "/srv/samba/tech", comment: "技术部资料",
                read_only: true, guest_ok: false, browseable: true,
                valid_users: "alice bob itadmin @tech",
                users_ro: ["itadmin"], users_rw: ["alice", "bob"], user_groups: ["@tech"],
                user_mode: "listed",
                exists: true, writable: true
            },
            {
                name: "docs", path: "/srv/samba/docs", comment: "公告资料：匿名只读，管理员可写",
                read_only: true, guest_ok: true, browseable: true,
                valid_users: "", users_ro: [], users_rw: ["alice"], user_groups: [],
                user_mode: "guest_read", exists: true, writable: true
            },
            {
                name: "backup", path: "/srv/samba/backup", comment: "备份归档，只读",
                read_only: true, guest_ok: true, browseable: false,
                valid_users: "itadmin", users_ro: ["itadmin"], users_rw: [], user_groups: [], user_mode: "listed",
                exists: true, writable: true
            }
        ],
        addresses: [{ name: "ens18", address: "192.168.1.20" }],
        services: {
            smbd: { name: "smbd", active: "active", enabled: "enabled", sub: "running" },
            nmbd: { name: "nmbd", active: "active", enabled: "enabled", sub: "running" }
        },
        check: { ok: true, messages: [] },
        sessions: 2,
        logs: [
            "smbd version 4.17.12-Debian started.",
            "Processing section \"[public]\"",
            "Processing section \"[tech]\"",
            "Processing section \"[backup]\"",
            "Loaded services file OK.",
            "Server role: ROLE_STANDALONE"
        ],
        default_share_root: "/srv/samba",
        running: true,
        state_text: "运行中",
        timestamp: Math.floor(Date.now() / 1000)
    };

    var users = [
        { name: "alice", uid: 1001, gecos: "财务部 张敏", shell: "/bin/bash", in_samba: true },
        { name: "bob", uid: 1002, gecos: "技术部 李工", shell: "/bin/bash", in_samba: true },
        { name: "carol", uid: 1003, gecos: "", shell: "/bin/bash", in_samba: false },
        { name: "deploy", uid: 1004, gecos: "", shell: "/usr/sbin/nologin", in_samba: false },
        { name: "itadmin", uid: 1005, gecos: "IT 管理员", shell: "/bin/bash", in_samba: true },
        { name: "zhangwei", uid: 1006, gecos: "", shell: "/bin/bash", in_samba: false }
    ];

    var demoConf = [
        "[global]",
        "\tworkgroup = OFFICE",
        "\tnetbios name = FILESERVER",
        "\tserver string = 部门文件服务器",
        "\tsecurity = user",
        "\tmap to guest = Bad User",
        "\tguest account = nobody",
        "\tlocal master = yes",
        "\tpreferred master = yes",
        "\tos level = 65",
        "\twins support = yes",
        "",
        "[homes]",
        "\tcomment = Home Directories",
        "\tread only = no",
        "\tbrowseable = no",
        "",
        "[printers]",
        "\tcomment = All Printers",
        "\tpath = /var/tmp",
        "\tprintable = yes",
        "",
        "[公共资料]",
        "\tpath = /srv/samba/公共资料",
        "\tread only = no",
        "\tguest ok = yes",
        "",
        "[tech]",
        "\tpath = /srv/samba/tech",
        "\tvalid users = alice bob itadmin @tech",
        "\tread only = yes",
        "\twrite list = alice bob",
        "\tguest ok = no",
        ""
    ].join("\n");

    var demoTree = {
        "/": ["bin", "boot", "data", "etc", "home", "srv", "var"],
        "/data": ["ljr", "hzl", "share", "soft"],
        "/data/ljr": [],
        "/data/hzl": [],
        "/data/share": [],
        "/data/soft": [],
        "/srv": ["samba"],
        "/srv/samba": ["公共资料", "tech", "docs", "backup"],
        "/home": ["ljr", "hzl"]
    };

    var commands = {
        "users.list": function () { return { ok: true, users: users, guest_account: "nobody" }; },
        "config.show": function () {
            return { ok: true, path: "/etc/samba/smb.conf", text: demoConf };
        },
        "dirs.list": function (payload) {
            var raw = (payload.path || "/").trim() || "/";
            var dir = raw;
            var prefix = "";
            if (dir.length > 1 && dir.endsWith("/")) { dir = dir.slice(0, -1); }
            if (!demoTree[dir]) {
                var cut = dir.lastIndexOf("/");
                if (cut > 0) { prefix = dir.slice(cut + 1); dir = dir.slice(0, cut); }
                else if (cut === 0) { prefix = dir.slice(1); dir = "/"; }
            }
            var names = (demoTree[dir] || []).filter(function (name) {
                return !prefix || name.toLowerCase().indexOf(prefix.toLowerCase()) === 0;
            });
            var parent = dir === "/" ? "/" : dir.slice(0, dir.lastIndexOf("/")) || "/";
            return {
                ok: true, dir: dir, parent: parent, prefix: prefix, truncated: false,
                entries: names.map(function (name) {
                    return { name: name, path: dir === "/" ? "/" + name : dir + "/" + name };
                })
            };
        },
        "user.save": function () {
            return { ok: true, message: "已修改 alice 的 Samba 密码", users: users };
        },
        "user.delete": function () {
            return { ok: true, message: "已从 Samba 移除", users: users };
        },
        status: function () { return snapshot; },
        "global.save": function (payload) {
            snapshot.global.netbios_name = payload.netbios_name;
            snapshot.global.workgroup = payload.workgroup;
            snapshot.global.server_string = payload.server_string;
            snapshot.global.anonymous = payload.anonymous;
            snapshot.global.local_master = payload.local_master;
            snapshot.global.preferred_master = payload.preferred_master;
            snapshot.global.os_level = payload.os_level;
            snapshot.global.wins_support = payload.wins_support;
            return { ok: true, message: "配置已保存并生效", status: snapshot };
        },
        "share.save": function () {
            return { ok: true, message: "配置已保存并生效", status: snapshot };
        },
        "wsd.status": function () {
            return { ok: true, wsd: snapshot.wsd };
        },
        "wsd.save": function (payload) {
            snapshot.wsd.installed = true;
            snapshot.wsd.enabled = !!payload.enabled;
            snapshot.wsd.active = !!payload.enabled;
            return {
                ok: true,
                message: payload.enabled ? "已在 Windows「网络」中广播服务器名 FILESERVER" : "已关闭 Windows 网络广播",
                wsd: snapshot.wsd
            };
        },
        "share.delete": function () {
            return { ok: true, message: "已删除共享", status: snapshot };
        },
        service: function () {
            return { ok: true, message: "smbd 已执行 restart", status: snapshot };
        },
        install: function () {
            return { ok: true, message: "Samba 安装完成", status: snapshot };
        }
    };

    window.cockpit = {
        spawn: function (args) {
            var resolve;
            var reject;
            var promise = new Promise(function (res, rej) { resolve = res; reject = rej; });
            var payload = {};
            promise.input = function (text) {
                try { payload = JSON.parse(text); } catch (e) { payload = {}; }
                return promise;
            };
            var command = args[args.length - 1];
            window.setTimeout(function () {
                var handler = commands[command];
                if (!handler) { reject(new Error("未知命令：" + command)); return; }
                resolve(JSON.stringify(handler(payload)));
            }, 150);
            return promise;
        }
    };
})();
