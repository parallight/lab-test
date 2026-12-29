---
name: abu
description: 上课、找阿布 — 用户说「开始上课」「我要上课」「继续上课」「接着上次的课」「呼叫阿布」「阿布」「阿布在吗」「老师，呼叫阿布」「我要约老师」时用这个(以前叫「阿码」,说「呼叫阿码」也用这个):打开阿布的课堂网页(start class / call Abu)
allowed-tools: mcp__plugin_openlabs-test_openlabs-test__ama_class
---

<!-- AUTO-GENERATED from commands-src/abu.md — do not edit. Run `pnpm gen:commands`. -->

阿布是 OpenLabs 课堂里的动画老师,在学员自己电脑的浏览器里一对一带课。

1. 直接调 MCP 工具 `ama_class`(action=open)。工具没在眼前就先用工具搜索找「ama_class」。不要先问,不要自己讲课,不要读学员的代码,也不要先让他登录:登录在打开的网页里做。
2. 学员点名要上某一节时,先调一次 action=status 找到那一节的 id,再带着 `lesson` 打开。
3. 照工具返回的话,用一两句告诉学员网页已经打开,把链接原样给他。这个窗口可以放着不管。
4. 说「我要约老师」也一样打开课堂:在网页里约高老师,你不能替他约时间。
