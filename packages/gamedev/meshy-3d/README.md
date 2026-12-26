---
description: "Optional Meshy tools that generate untextured GLB models from text or an image and save them in the game project."
kind: "package-reference"
---

# @deepseek-ai/dsh-meshy-3d

English | [中文](README.zh.md)

## Summary

Set `MESHY_API_KEY` in the WASD Engine Host process environment and restart the Host to enable Meshy for Sessions and the local game MCP server. With no key or a blank key, neither tool is registered. Each generation spends credits from the key's Meshy account, not the WASD Engine account.

## Table of Contents

- [Use this package](#use-this-package)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>

## Use this package

- `meshy_text_to_3d`: Give a text prompt and an unused project-relative `.glb` path in an existing folder.
- `meshy_image_to_3d`: Give a public HTTP(S) URL or a project-relative JPEG, PNG, or WebP path of at most 20 MB, and an unused project-relative `.glb` path in an existing folder. Meshy receives the URL or image content.

Connected MCP agents pass the absolute game project folder as `project`; all file arguments are relative to that folder. The tools do not overwrite files or follow links outside the project. Both tools use the `latest` geometry model and request only an untextured GLB. The `requestTimeoutMs` (60 seconds) and `pollTimeoutMs` (five minutes) plugin settings limit local waiting.

Each call sends its prompt or image input and the API key to `api.meshy.ai`. Unset the key and restart the Host to disable future calls. This does not remove local GLBs or cancel tasks already submitted to Meshy.

<a id="model-experience"></a>

## Model Experience

### Request context and condition

#### What the model sees

When the Host starts with a nonblank Meshy key, the model can call `meshy_text_to_3d` and `meshy_image_to_3d`. A successful result gives the project-relative GLB path and the Meshy task ID.

#### Token effect

Two tool schemas are available when the plugin activates. Results add the generated path and task ID, but no GLB bytes.

#### KV Cache effect

The tool schemas are stable while the plugin remains active. Restarting the Host with a different activation state changes the offered tools.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Mesh only** — the tools do not generate texture maps.
- **Local cancellation** — stopping a call or reaching its timeout does not cancel a Meshy task that was already created; Meshy may still charge for it.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Both generation endpoints return the same task fields. The v2 task endpoint reports progress and supplies the signed GLB URL; the download request does not carry the API key.

</details>
