<div align="center">

# 齐取 · QiQu

**快递散落各处，取件一目了然。**

Android 8.0+ · 淘宝 / 京东 / 拼多多 · 多账号 · 非商业许可

[**下载 Android 版**](https://update.xmwy0712.dpdns.org/qiqu/app/latest.apk)　·　[**官网互动演示**](https://update.xmwy0712.dpdns.org/qiqu/)　·　[GitHub Releases](https://github.com/xmwy0712/QiQu/releases/latest)　·　[反馈问题](https://github.com/xmwy0712/QiQu/issues)

**浏览器版**　[下载 Edge / Chrome 插件 2.1.0](https://github.com/xmwy0712/QiQu/releases/tag/web-v2.1.0)　·　[安装说明与源码](./extension/)

<a href="https://update.xmwy0712.dpdns.org/qiqu/">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/night.png">
    <img src="docs/desktop.png" alt="齐取官网互动演示，用示例包裹展示取件码、取件地点和运输状态" width="100%">
  </picture>
</a>

</div>

## 出门取件前，先看一眼齐取

- **哪些到了？** 一键同步多个平台和账号，分开查看「运输中」和「待取件」。
- **去哪儿取？** 按平台或相似取件位置分组，同一站点的取件码放在一起。
- **怎么管理账号？** 在「模块管理」添加独立账号，也可以单独更新官方平台模块。

## 第一次使用

1. 在模块管理中选择平台，在平台页面自行登录。需要切换账号时，可添加独立账号。
2. 回到首页，点「一键同步」。遇到平台验证时，请按页面提示操作。
3. 在「待取件」里按平台或取件位置查看。没有读到取件码时，仍会显示已获取的取件位置。

不同平台的地址写法可能不同。地点按相似度分组，实际取件请以平台最新通知为准。网页改版、登录失效或平台访问限制都可能影响同步。拼多多使用桌面模式，平台仍可能要求重新登录或让其他设备下线。

## 隐私与反馈

[阅读齐取隐私政策](https://update.xmwy0712.dpdns.org/qiqu/privacy.html) · [查看仓库内的政策正文](assets/PRIVACY.zh.txt)

首次打开或升级后，可离线查阅隐私政策和许可协议。在「设置 → 关于齐取 → 隐私政策」可重读政策或撤回同意。隐私请求请发送至 xmwy0824@gmail.com，不要在公开 Issue 里提交个人资料。

齐取通过设备上的网页读取订单，在本机保存同步摘要。检查应用更新和官方模块时会访问下载站。请只导入可信来源的模块。

反馈问题时请注明设备型号、Android 版本、应用版本和操作步骤。请勿公开账号、订单、二维码、取件码、电话、地址或登录信息。

## 使用许可与贡献 · Licensing and contributions

齐取提供源码查阅，个人非商业使用免费。商业使用、转载安装包或复用受保护的代码须事先取得书面许可，协议明确允许的情形和法定权利除外。欢迎分享官方下载链接。

Personal non-commercial use is free. Commercial use, redistribution and reuse of protected code require prior written permission unless the license or applicable law permits otherwise.

- [非商业使用许可 / Non-Commercial License 1.0](LICENSE)
- [版权声明 / Copyright notice](COPYRIGHT.md)
- [贡献协议与确认步骤 / Contributor agreement and confirmation](CLA.md)

提交代码前请阅读贡献协议。每位贡献者保留著作权，并在合并前单独确认允许项目商业使用和再许可。Please read the CLA before submitting code. Each author must confirm their grant in a separate pull request comment before merge.

## 本地构建

本仓库根目录是 Android 应用模块。可在 Android Studio 中打开，使用 JDK 17、Gradle 8.9 和 Android SDK 35，执行 `gradle assembleDebug`。最低系统版本为 Android 8.0。

仓库不包含发布签名、官方模块私钥或作者收款图片。自行构建默认不显示赞助入口，签名不同的安装包不能直接覆盖官方版本。发布版的「自愿支持作者」位于「设置 → 关于齐取」，所有功能均可免费使用。

齐取是独立开发的工具，与上述购物平台没有隶属关系。

© [xmwy0712](https://github.com/xmwy0712)