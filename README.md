# FileBridge

放在 GitHub Pages 上的个人「文件传输助手」，界面是聊天对话流：在任何一个设备打开网页，像发消息一样发文字或文件，其他设备打开同一页面就能看到、复制、下载。

- 网页部署在本仓库（公开，只包含页面代码，不含任何密钥）
- 每条消息（文字与文件）以对象形式存放在数据仓库（默认私有）`file-bridge-data` 的 `files/` 目录
- 收发走 GitHub Contents API，凭证是各自设备创建的 Fine-grained Token，只保存在浏览器 localStorage

## 结构

- `index.html` / `style.css` / `app.js` — 页面本体（纯静态，无构建步骤）
- `.github/workflows/deploy.yml` — push 到 main 自动发布到 GitHub Pages

## 修改页面

改完 `index.html` / `app.js` / `style.css` 后 commit 并 push 到 main，Pages 会在一分钟左右自动更新。改动静态文件时记得把 `index.html` 里引用的 `?v=` 版本号加一，避免 CDN 继续提供旧缓存。
