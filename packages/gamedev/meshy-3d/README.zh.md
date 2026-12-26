---
description: "可选的 Meshy 工具从文本或单张图片生成无纹理 GLB 模型，并将其保存到游戏项目。"
kind: "package-reference"
---

# @deepseek-ai/dsh-meshy-3d

[English](README.md) | 中文

## 概述

在 WASD Engine 的 Host 进程环境中设置 `MESHY_API_KEY`，然后重启 Host，即可在 Session 和本地游戏 MCP 服务器中使用 Meshy。未设置密钥或密钥为空白时，两个工具均不注册。每次生成消耗的是该密钥所属 Meshy 账户的额度，而不是 WASD Engine 账户的额度。

## 目录

- [使用此包](#use-this-package)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>

## 使用此包

- `meshy_text_to_3d`：提供文本提示词，并在项目内已有目录中指定一个尚未使用的相对 `.glb` 路径。
- `meshy_image_to_3d`：提供公开的 HTTP(S) URL，或项目内不超过 20 MB 的 JPEG、PNG 或 WebP 图片的相对路径，并在项目内已有目录中指定一个尚未使用的相对 `.glb` 路径。Meshy 会收到 URL 或图片内容。

通过 MCP 连接的 Agent 将游戏项目目录的绝对路径作为 `project` 传入；其他文件参数均相对于该目录。工具不会覆盖文件，也不会跟随指向项目外的链接。两个工具都使用 `latest` 几何模型，仅请求无纹理 GLB。插件设置 `requestTimeoutMs`（60 秒）和 `pollTimeoutMs`（五分钟）限制本地等待时间。

每次调用都会将提示词或图片输入以及 API 密钥发送到 `api.meshy.ai`。移除密钥并重启 Host 可停用后续调用，但不会删除本地 GLB，也不会取消已提交给 Meshy 的任务。

<a id="model-experience"></a>

## 模型体验

### 请求上下文与条件

#### 模型看到的内容

如果 Host 启动时有非空白的 Meshy 密钥，模型就可以调用 `meshy_text_to_3d` 和 `meshy_image_to_3d`。成功时，结果包含 GLB 在项目中的相对路径和 Meshy 任务 ID。

#### Token 影响

插件激活时提供两个工具 schema。结果只添加生成文件的路径和任务 ID，不包含 GLB 字节。

#### KV Cache 影响

插件激活期间，工具 schema 保持不变。重启 Host 后如果激活状态改变，提供的工具也会改变。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **仅生成网格** — 工具不生成纹理贴图。
- **本地取消** — 停止调用或等待超时不会取消已创建的 Meshy 任务；Meshy 仍可能扣除额度。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>供维护者参考的背景信息 — 点击展开</summary>

两个生成端点都返回相同的任务字段。v2 任务端点报告进度并提供已签名的 GLB URL；下载请求不携带 API 密钥。

</details>
