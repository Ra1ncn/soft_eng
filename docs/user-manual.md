# Quiz Studio 使用手册 · User Manual

[中文操作说明](#中文操作说明) · [English quick start](#english-quick-start)

## 中文操作说明

### 第一次打开

1. 在 Finder 中打开项目文件夹 `soft_eng-main`，双击 **Start Quiz Studio.command**。等终端显示 **Quiz Studio is ready** 后，浏览器会自动打开。也可以直接访问 [本机 Quiz Studio](http://127.0.0.1:5670)。
2. 使用下方的本机演示账号登录。这台 Mac 已装好依赖。在另一台 Mac 上首次启动时，需要先有 `npm` 并联网下载依赖。
3. 使用期间保持启动用的终端窗口打开。用完双击 **Stop Quiz Studio.command**。下次启动后，已保存的测验、交卷记录、成绩和讲解都还在。

| 身份 | 邮箱 | 初始密码 |
| --- | --- | --- |
| 老师 | `teacher@example.test` | `QuizStudio2026!` |
| 学生 | `student@example.test` | `QuizStudio2026!` |
| 第二位学生 | `student2@example.test` | `QuizStudio2026!` |

**同一台 Mac 同时演示两种身份**时，在普通窗口登录老师，在无痕或私人浏览窗口登录学生。普通标签页共享登录状态。也可以点右上角 **Sign out**，再换账号登录。

### 先用示例测验体验错题讲解

1. 以 `student@example.test` 登录。在 **Your quizzes** 找到 **Database fundamentals**，点 **Open quiz**。如果使用第二位学生，在 **Join with a quiz code** 输入 `QUIZDEMO`，点 **Join quiz**。
2. 第一题选择 **Primary key**。第二题勾选 **Values are unique** 和 **Values may repeat**。这个组合会故意漏掉一个正确选项，并多选一个错误选项。
3. 点 **Submit answers**。确认框会显示已答题数；点 **Keep reviewing** 可返回检查，再点确认框里的 **Submit answers** 才正式交卷。
4. 成绩页应显示 **1 / 2**。在第二题下点 **Explain my mistake**。讲解会指出漏选了 **Values cannot be NULL**，以及为什么 **Values may repeat** 与主键的唯一性冲突。刷新页面可以重看这条讲解。

![学生在第二题展开讲解后看到漏选项、多选项和复习建议。Student feedback for a missed and an extra choice.](manual/explanation.png)

每个学生对每份测验只能交卷一次。如果列表按钮已经是 **View result**，可直接打开已有成绩和讲解。要重新演示作答，用尚未提交的第二个学生账号加入相同的测验即可。

### 老师如何出题、发布和查看成绩

1. 以老师身份登录，在 **Your quizzes** 点 **Create a quiz**。填写 **Quiz title**，在 **Deadline** 选择截止时间，输入框下方会显示使用的时区。
2. 在 **Question text** 写题干，填写至少两个选项，并在正确选项旁勾选 **Correct**。题型选 **Single choice** 时标一个正确选项；选 **Multiple select** 时可标多个，至少要有一个。用 **Add option** 增加选项，或点 **Add question** 增加题目。
3. 想稍后继续，点 **Save draft**；回到工作台用 **Edit draft** 重开。准备发给学生时点 **Publish quiz**。发布会锁定题目、答案和截止时间，先核对一次。
4. 发布后，在 **Share with students** 找到测验码，或点 **Copy link** 复制加入链接。本机版的链接指向 `127.0.0.1`，可直接在**同一台 Mac** 的学生浏览器窗口中打开。
5. 学生交卷后，在老师工作台点该测验的 **View results**，可查看每位已交卷学生的姓名、分数、提交时间，以及 **On time** 或 **Late** 状态。

![发布页上的测验码与 Copy link 按钮。The published quiz displays the access code and share link.](manual/published-quiz.png)

截图取自单独的演示实例，链接端口与本机默认的 `5670` 可能不同。请从自己的发布页复制链接或测验码。

### 学生如何完成自己的测验

- **加入。** 在学生工作台输入老师给的码，点 **Join quiz**；也可以打开老师的链接。若系统要求登录，请使用学生账号，登录后会继续加入该测验。
- **作答。** 单选题只选一个，多选题勾选所有符合条件的选项。未交卷时，同一账号、同一标签页刷新后可恢复草稿。交卷前可查看 **Your progress**，检查有没有漏答。
- **评分。** 每题 1 分。多选题只有选项集合与标准答案完全一致才得分；漏选、多选和空答均为 0 分。系统以服务端收到交卷的时间为准，恰好在截止时间收到算准时，晚交仍接收并标 **Late**，分数不会自动扣减。
- **回看。** 在工作台点 **View result** 查看自己的成绩、所选答案和正确答案。错题和空答题可点 **Explain my mistake**。如讲解提示 **Ask your teacher to review this question**，可请老师核对题意；讲解不改变成绩。

### 如何切换到自己的模型 API

默认的 **Sample explanation** 可离线体验，不消耗模型额度。已有兼容的模型服务时，可按以下步骤启用在线讲解。

1. 双击 **Stop Quiz Studio.command**。在项目文件夹按 **⌘ + Shift + .** 显示隐藏文件，用文本编辑器打开 `.env.mac`。
2. 找到下面这些配置项并修改。`AI_ENDPOINT_URL` 填服务商提供的**完整请求地址**，`AI_MODEL` 填模型标识，`AI_API_KEY` 填自己的密钥。两个额度值均须为正整数；下方数字仅示范格式，请按自己的预算填写。

```dotenv
AI_MODE=live
AI_ADAPTER=chat-completions-v1
AI_ENDPOINT_URL=
AI_MODEL=
AI_API_KEY=
AI_MAX_CALLS_PER_STUDENT_PER_HOUR=5
AI_DAILY_TOKEN_BUDGET=30000
```

3. 保存后重新启动，回到一份已交卷的错题，点 **Explain my mistake**。看到 **AI-generated guidance** 表示已取得并保存在线模型的回复。同一题、同一模型配置版本的成功讲解可以重复打开。生成失败时，如果页面提供 **Retry explanation**，最多可手动重试两次；成绩仍可查看。
4. 如需恢复样例，把 `AI_MODE` 改回 `fixture` 并重启。`.env.mac` 也含本机数据库连接信息，请只在本机填写和保存。

`chat-completions-v1` 适用于支持非流式 Chat Completions、JSON 输出和 `max_completion_tokens` 的接口。若使用项目约定的 JSON 网关，可选择 `json-gateway-v1`；请求和返回格式见 [API 文档](api.md)。如果浏览器打不开，先检查启动终端是否仍在运行，以及终端实际显示的地址。

## English quick start

1. **Launch.** Double-click **Start Quiz Studio.command** in the project folder and keep its Terminal window open. Visit [Quiz Studio on this Mac](http://127.0.0.1:5670). Use the accounts in the table above. For a two-role demo, sign in as the teacher in a regular window and as the student in a private window.
2. **Publish as a teacher.** Select **Create a quiz**, enter a title and deadline, add questions and mark the correct options. **Save draft** lets you return later using **Edit draft**. **Publish quiz** locks the content, answer key and deadline. Give the student the code or use **Copy link** on the published quiz page.
3. **Submit as a student.** Enter the teacher's code under **Join with a quiz code** and select **Join quiz**, or open the share link on the same Mac. Complete the quiz, select **Submit answers** and confirm. Each student gets one submission. Each exact match earns one point. Late submissions are accepted and labeled **Late** with no automatic score penalty.
4. **Try the sample.** Open **Database fundamentals** or join `QUIZDEMO`. Select **Primary key** for question 1. For question 2 choose **Values are unique** and **Values may repeat**. After submission, expect **1 / 2**. Use **Explain my mistake** on question 2 to see both the missed choice and the extra one. On later visits use **View result** as the student or **View results** as the teacher.
5. **Use your own model.** The default **Sample explanation** runs offline. Stop the app, fill in the live adapter settings in `.env.mac` using the example above, then restart and request feedback on an incorrect or unanswered question. A successful live response is labeled **AI-generated guidance**. Keep the key on your Mac. The [setup guide](../README.md#use-a-model-api) explains compatible endpoints and limits.
6. **Finish.** Double-click **Stop Quiz Studio.command**. Your records remain available the next time you start the app.
