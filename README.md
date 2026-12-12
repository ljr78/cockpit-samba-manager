# Cockpit Samba 共享管理（cockpit-samba-manager）

给 Debian / Ubuntu 上的 Cockpit 加一个页面，用来图形化配置 Samba 文件共享：设置**服务器名称**、**工作组**、**匿名访问**、**共享目录**，并查看 **smbd / nmbd 服务状态**。

不需要手动编辑 `/etc/samba/smb.conf`，页面上保存即写入并自动重载服务。

## 功能

**服务器设置**

- 服务器名称（写 `netbios name`，Windows「网络」里显示的名字，最长 15 字符）
- 工作组 / 域（写 `workgroup`）
- 服务器描述（写 `server string`，可留空）
- 匿名访问开关：打开写 `map to guest = Bad User` + `guest account = nobody`
- **修改 Samba 密码**按钮：列出本机可用于 Samba 的本地账号（UID ≥ 1000），把它们添加到 Samba（`smbpasswd -a`）、直接改密码（`smbpasswd`）或从 Samba 移除（`smbpasswd -x`）

**共享目录**（页面第二个标签）

- 添加 / 编辑 / 删除共享，改名、换路径都支持；共享名支持汉字（最长 64 字符，不含 `[ ] = / \ " , ; * ? < > |`）
- 只读或读写（`read only`，读写时自动写 `create mask` / `directory mask`）
- **按用户分配权限**：在共享里逐个用户选「无权限 / 只读 / 读写」，读写名单写 `write list`，名单外的账号连不进来（`valid users`）。列表只显示**已加入 Samba** 的账号——没设过 Samba 密码的系统用户不会出现在这里，先去「修改 Samba 密码」里添加
- **匿名只读 + 指定用户读写**：同一个共享勾上「允许匿名访问」再给几个人设成「读写」，匿名只能看不能改，这几个人可以写入（只读账号记进 `read list`，下次打开弹窗仍是「只读」）
- 每个共享独立控制「允许匿名」（`guest ok`）与「在网络中显示」（`browseable`）
- 目录不存在时可自动创建；匿名可写的新目录自动设为 `nobody:nogroup` + `2775`

**服务状态**

- 页面标题旁显示本模块版本号（如 `v1.3.3`），副标题显示 Samba 自身版本与 smbd / nmbd 状态
- smbd / nmbd 的运行状态、开机自启状态，一键启动 / 停止 / 重启
- 已连接客户端会话数、`testparm` 配置校验结果，以及展开即可查看的 `/etc/samba/smb.conf` 全文
- 系统里没装 Samba 时，页面顶部直接给出「安装 Samba」按钮（走 apt）

**Windows 网络发现（WSD 广播）**

- Windows 10 1709 之后默认移除了 SMB1 客户端，靠 NetBIOS 广播维护的「网上邻居」浏览列表随之失效，Samba 服务器即使 `nmbd` 正常也不会出现在 Windows 的「网络」里（直接输 `\\192.168.0.141` 或 `\\名字` 仍能访问）
- 打开这个开关会安装并启动 `wsdd2`，用 WS-Discovery 把服务器名广播出去，Windows 的「网络」里随即出现这台机器；开关关掉就停用并删除配置
- 广播用的名字取自 `smb.conf` 的 `netbios name`、工作组取自 `workgroup`，改了名字保存后会自动重写配置并重启广播
- 需要放行端口：`3702/udp`、`3702/tcp`（WSD 与属性查询）、`5355/udp`（LLMNR）

## 加载速度

- 页面每次刷新只向后端发起一次调用；smbd 版本、本模块版本、`testparm` 校验结果、连接数都缓存在 `/var/cache/samba-manager`，`smb.conf` 一改动就自动失效
- smbd / nmbd / wsdd2 三者的状态合并成一次 `systemctl show` 查询，Windows 网络发现的状态随 `status` 一起返回，页面加载不再为它单独启动一次后端脚本
- 服务状态本身按 2 秒短期缓存：连着刷新、来回切标签不会重复跑 `systemctl`；启动 / 停止 / 安装 / WSD 开关这类真正改变状态的命令会强制重读
- 后端脚本用 `python3 -S` 启动，并且不在热路径导入 `shutil`、`tempfile`、`traceback`，省下几毫秒的解释器初始化时间
- 打开页面后空闲时预热本机账号列表，共享弹窗、账号弹窗不再出现「正在读取本机账号…」
- 上次的状态快照存在浏览器本地，重进页面先立刻画出界面，再向后端确认最新数据
- 共享列表内容没变化时不重建表格，20 秒轮询不会让表格闪一下
- 实测（Debian 13 / 192.168.0.141）：状态接口从最初的 229 ms 降到冷读约 55 ms、命中服务缓存约 43 ms；页面加载的后端调用次数由 2 次降到 1 次

## 界面

![主界面](docs/screenshot-main.png)

共享列表里直接能看到每个共享授权了几个人、谁读写谁只读：

![添加共享](docs/screenshot-add-share.png)

编辑共享时逐个用户点选权限，选中的人立刻显示「读写」或「只读」：

![用户权限](docs/screenshot-share-users.png)

![Samba 账号与密码](docs/screenshot-accounts-edit.png)

## 安装

要求：Debian 12+ 或 Ubuntu 22.04+（Cockpit ≥ 246），已装 Cockpit（`apt install cockpit`），Python 3。

**方式一：deb 包（推荐）**

```bash
sudo dpkg -i cockpit-samba-manager_1.8.4_all.deb
```

**方式二：源码脚本**

```bash
sudo sh ./install.sh
# 可选参数：--no-samba（不自动装 samba）  --no-service（不自动启服务）
```

装完直接访问 `https://<服务器IP>:9090`，左侧菜单里会多出 **Samba 共享**，无需重启 Cockpit。

首次点「保存」时 Cockpit 会弹出管理员授权框（走 sudo），授权一次本次会话内不再重复询问。执行操作的用户需要在 `sudo` 组里。

## 使用说明

1. **服务器设置**：填好服务器名称和工作组，和局域网里其它机器的工作组保持一致，客户端才能在「网络」里看到这台机器。改完点「保存服务器设置」。
2. **匿名访问**：服务器设置里的开关只是全局开关（`map to guest = Bad User`）；要让某个共享真正允许免密访问，还要在该共享上勾选「允许匿名访问」。
3. **添加共享**：填共享名（支持汉字，例如「公共资料」）+ 目录路径，选择只读/读写、是否匿名、是否在网络中显示。目录不存在时勾选「自动创建」即可，路径建议放在 `/srv/samba/` 下。
4. **分配用户权限**：在共享弹窗的「用户权限」列表里给每个账号点「只读」或「读写」，什么都不点就是没有权限。三种组合：
   - 一个人都不选：由「只读」复选框决定所有用户是只读还是可读写；
   - 选了人、不勾「允许匿名访问」：名单制，只有名单里的账号能进，读写看各自的设置；
   - 选了人、勾上「允许匿名访问」：匿名只能只读浏览，名单里设成「读写」的账号可以写入，其它账号也只能读。这就是「公共盘人人能看、管理员能改」的用法。
5. **账号与密码**：点服务器设置右上角「修改 Samba 密码」，弹窗里会列出本机所有可用账号。没加过的点「添加到 Samba」，输入两遍密码即可；已有账号点「修改密码」就地改；「移除」只删 Samba 账号，系统账号保留。密码只写进 Samba 数据库（`tdbsam`），和系统登录密码互不影响。
6. **访问**：Windows 资源管理器输入 `\\服务器名` 或 `\\IP`；Linux/macOS 用 `smb://IP/共享名`。非匿名共享用「用户名 + 刚设置的 Samba 密码」登录。

## 写入了哪些配置

| 界面项 | smb.conf 中的键 |
| --- | --- |
| 服务器名称 | `[global] netbios name` |
| 工作组 / 域 | `[global] workgroup` |
| 服务器描述 | `[global] server string` |
| 匿名访问（开） | `[global] map to guest = Bad User`、`guest account = nobody`、`usershare allow guests = yes` |
| 匿名访问（关） | `[global] map to guest = Never` |
| 共享目录 | `[共享名] path`、`comment`、`read only`、`guest ok`、`browseable`、`create mask`、`directory mask` |
| 用户权限（选了人） | `[共享名] valid users = 名单`、`write list = 读写名单`、`read only = yes`；名单外的账号与匿名都进不来 |
| 用户权限（没选人） | 删掉 `valid users` / `write list`，回到由 `read only` 决定的全局只读/读写 |
| 匿名只读 + 名单读写 | 不写 `valid users`（否则会把匿名拒掉），写 `read only = yes` + `write list = 读写名单`，再用 ACL 给这些账号目录写权限 |
| Samba 账号 / 密码 | 不写 smb.conf，写 Samba 用户数据库（默认 `passdb backend = tdbsam`，`/var/lib/samba/private/passdb.tdb`） |

保存逻辑：

- 只改真正变化的行，原有注释、顺序、大小写和其它自建参数全部保留
- 写入前跑 `testparm` 校验，不通过直接放弃保存并提示原因
- 旧配置自动备份到 `/var/backups/samba-manager/`（保留最近 20 份）
- 保存成功后 `systemctl reload-or-restart smbd`，客户端立即生效

## 客户端注意事项

- **Windows 10/11 默认禁止 guest 访问**。匿名共享要用起来，要么在客户端组策略里启用「不安全的来宾登录」（`AllowInsecureGuestAuth=1`），要么在本模块里给共享配一个 Samba 账号（`guest ok = no`，然后用 `smbpasswd -a 用户名` 建账号）。这是 Windows 的安全策略，不是 Samba 配置问题。
- 防火墙需要放行 Samba：`ufw allow Samba`，或手工放行 TCP 139/445、UDP 137/138；要让 Windows「网络」里看得见，还要放行 UDP/TCP 3702 与 UDP 5355。
- 只想让某几个人访问的共享，在共享弹窗的「用户权限」里给这些人选「只读」或「读写」即可，不用手写 `valid users`。手工写在 smb.conf 里的 `@组名`（如 `@sambashare`）会被识别并原样保留，界面上的用户改动不会把它冲掉。

## 目录结构

```
samba-cockpit/
├── manifest.json            Cockpit 模块声明（菜单入口、CSP）
├── index.html               页面骨架
├── app.js                   前端逻辑（调用后端、渲染、表单校验）
├── style.css                样式（自适应浅色/深色）
├── backend/samba-helper     后端助手（Python 3，root 身份执行）
├── install.sh / uninstall.sh
├── packaging/build-deb.sh   打包脚本
└── dev/                     仅用于本地预览界面，不随安装部署
```

后端 `samba-helper` 的可用命令：`status`、`global.save`、`share.save`、`share.delete`、`service`、`install`、`users.list`、`user.save`、`user.delete`，参数从 stdin 读 JSON，结果打印 JSON，便于单独调试：

```bash
echo '{"action":"restart"}' | sudo /usr/local/libexec/samba-manager/samba-helper service
sudo /usr/local/libexec/samba-manager/samba-helper status | python3 -m json.tool
```

调试时可用 `SM_ROOT=/tmp/fakeroot`（指向另一份 smb.conf 目录树）和 `SM_NO_SYSTEMD=1`（跳过 systemctl）避免改动真机配置。

## 卸载

```bash
sudo ./uninstall.sh        # 或 sudo dpkg -r cockpit-samba-manager
```

只移除页面和后端脚本，`/etc/samba/smb.conf` 与 Samba 软件包都保留。

## 限制

- 面向独立文件服务器（`security = user`），不处理 AD 域控、域成员加入、打印机共享
- 只能为**已存在的系统账号**设置 Samba 密码；系统账号本身（`useradd`、系统登录密码）仍由系统管理
- 用户权限按**单个账号**分配；需要整组授权时，请把 `@组名` 直接写进该共享的 `valid users`，页面会保留但不会展示成可选按钮
- 名单模式下匿名访问不生效，页面会提示原因；共享里已有的 `@组` 与名单同时存在时，组内账号仍按组规则通行
- 匿名只读模式下不写 `valid users`，所以有 Samba 账号的人也能只读浏览，写入仍只限 `write list` 里的人
- 给读写用户授权目录写权限用 `setfacl`（`acl` 包）；deb 已把 `acl` 声明为依赖，`install.sh` 也会自动补装
- 密码通过 stdin 交给 `smbpasswd`，不出现在命令行参数里，也不写日志；但本模块不提供密码强度策略，仅校验长度 ≥ 6
- 服务操作依赖 systemd；容器里没有 systemd 时页面只显示配置，不显示启停能力
