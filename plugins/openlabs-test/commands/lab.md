---
name: lab
description: 上课入口 — 打开阿码的课堂,或者看在线实验列表和进度
---

<!-- AUTO-GENERATED from commands-src/lab.md — do not edit. Run `pnpm gen:commands`. -->

先分流:

- 学员说「开始上课」「呼叫阿码」「阿码」之类(和 /ama 相同)→ 直接调 `ama_class`(action=open),按返回的话告诉学员,结束。不要先问,不要自己讲课。
- 只打了命令,没说别的 → 调 `ama_class`(action=status)。**以前上过阿码的课** → 直接 `ama_class`(action=open),最后加一句「想看在线实验列表,告诉我『看实验』」。**还没上过** → 用选项卡(AskUserQuestion):上课:阿码带着你做出自己的智能体(推荐) / 在线实验:看可用的 lab 和进度。
- 学员选了在线实验、说「看实验」或提到某个 lab → 按下面做:

0. 在显示 lab 列表**之前**，先调 `get_inbox`（**`mark_seen` 传 false**，只 peek 不标记已读）。若有来自Mentor的未读批改/回复，在最前面提示一行「📬 Mentor回复了你的 X 条内容，/lab-read 查看」，然后再正常显示 lab 列表。没有就跳过这一步。
1. 调 `list_labs` 工具显示学员可用的 lab。
2. 如果工具返回"还没登录"，引导学员用 /lab-login 登录，不要继续。
3. 如果有进行中的 lab，先显示当前进度。
4. 列出可用 lab 后，用选项卡(AskUserQuestion):让学员选要开始/继续哪个 lab / 先看看，不要让他打字输 lab id。学员选定后调 `start_lab`。
5. 学员只是想看看就别强推，让他选"先看看"之类的选项。
