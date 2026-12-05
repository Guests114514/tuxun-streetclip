# 图寻 StreetCLIP 助手

在 [tuxun.fun](https://tuxun.fun/match?tab=world) 的世界模式对局里，按 **F8** 抓取当前街景，交给本地运行的 [StreetCLIP](https://huggingface.co/geolocal/StreetCLIP) 预测国家，然后自动把预测坐标点到答题地图上。

**最后的选择按钮永远由你手动点击。** 当前世界模式的按钮文字是「选择位置」，部分界面叫「确定选择」；脚本只负责落点，不负责提交。

> 仅用于学习、研究和休闲对局。积分赛/排位赛使用自动化可能违反平台规则并导致封号，请自行判断风险。模型训练数据不包含中国和印度，这两个国家的预测基本不可用。

## 它是怎么工作的

```
浏览器（tuxun.fun）                         本机
┌─────────────────────────┐        ┌──────────────────────────┐
│ Tampermonkey 油猴脚本    │  HTTP  │ FastAPI :8765            │
│  · F8 抓街景 canvas      │ ─────> │  · StreetCLIP (CPU)      │
│  · 显示 Top-3 国家       │ <───── │  · countries.json 坐标   │
│  · 找到答题地图并点击     │        │  · 返回国家 + 代表城市   │
└─────────────────────────┘        └──────────────────────────┘
```

StreetCLIP 是一个 CLIP 分类模型，只能输出「这张图更像哪个国家」，**不能回归经纬度**。所以坐标来自 `server/data/countries.json`：每个国家取人口最多的城市作为代表点。这是 v1 的精度上限；后续可以换成 Top-K 国家 + 城市级检索。

街景是 Google Street View 的 WebGL canvas，默认 `preserveDrawingBuffer:false`，直接 `toDataURL()` 会得到全黑图。脚本在 `document-start` 阶段给所有 WebGL context 强制打开 `preserveDrawingBuffer`，所以**安装或更新脚本后要刷新一次游戏页面**；补丁没生效时脚本会报“画布是黑的”，不会把黑图发给模型。

答题地图的点击按以下顺序尝试：

1. MapLibre：`project()` → 屏幕坐标；目标在视野外时 `jumpTo()` 后点地图中心
2. Leaflet：`latLngToContainerPoint()`
3. Google Maps：`setCenter()` 后点地图中心
4. 华为瓦片底图：根据 `getTile/{z}/{x}/{y}` 反算墨卡托像素坐标

地图实例通过 React fiber 和常见全局变量查找，不依赖写死的 CSS 选择器。

## 目录

```
.
├── server/
│   ├── __init__.py
│   ├── main.py              # FastAPI 服务：/health、/predict
│   ├── predictor.py         # StreetCLIP 加载、文本特征、推理
│   └── data/countries.json  # 244 个国家 + 代表城市（GeoNames 生成）
├── scripts/
│   ├── build_countries.py   # 重新生成 countries.json
│   └── smoke_test.py        # 本地样图测试 / prompt 模板对比
├── userscript/
│   └── tuxun-streetclip.user.js
├── models/                  # 模型权重（gitignore）
├── samples/                 # 本地测试图（gitignore）
├── requirements.txt
└── LICENSE
```

## 安装

需要 Python 3.11、约 3 GB 内存、约 4 GB 磁盘（模型 1.7 GB + PyTorch 等依赖）。CPU 推理即可，不需要显卡。

```bash
py -3.11 -m venv .venv
# Windows Git Bash:
source .venv/Scripts/activate
# Windows PowerShell:
# .\.venv\Scripts\Activate.ps1

pip install torch --index-url https://download.pytorch.org/whl/cpu
pip install -r requirements.txt
```

### 下载模型

模型权重 **不随仓库分发**。创建 `models/StreetCLIP/`，放入以下 8 个文件：

```
config.json
merges.txt
preprocessor_config.json
pytorch_model.bin
special_tokens_map.json
tokenizer.json
tokenizer_config.json
vocab.json
```

国内网络可以用镜像：

```bash
# Git Bash
HF_ENDPOINT=https://hf-mirror.com hf download geolocal/StreetCLIP --local-dir models/StreetCLIP
```

```powershell
# PowerShell
$env:HF_ENDPOINT = "https://hf-mirror.com"
hf download geolocal/StreetCLIP --local-dir models/StreetCLIP
```

也可以浏览器打开 <https://hf-mirror.com/geolocal/StreetCLIP/tree/main> 逐个下载。`pytorch_model.bin` 应为 1,711,981,793 字节。

模型许可证是 **CC BY-NC 4.0（非商业）**，使用前请阅读模型卡。

## 启动服务

```bash
python -m server.main
```

首次启动会加载约 1.7 GB 权重并预热，需要十几秒到一分钟。看到 Uvicorn 启动后检查：

```bash
curl http://127.0.0.1:8765/health
```

```json
{"ok":true,"model":"geolocal/StreetCLIP","device":"cpu","countries":244,"prompt":"Location: A Street View photo in {country}"}
```

可选环境变量：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8765` | 服务端口 |
| `STREETCLIP_THREADS` | `6` | CPU 线程数 |
| `STREETCLIP_MODEL_DIR` | `models/StreetCLIP` | 模型目录 |
| `STREETCLIP_PROMPT` | `Location: A Street View photo in {country}` | 文本模板，`{country}` 会被替换 |

## 安装油猴脚本

1. 安装 [Tampermonkey](https://www.tampermonkey.net/)。
2. 新建脚本，把 `userscript/tuxun-streetclip.user.js` 的内容完整粘贴进去，保存。
3. **刷新** <https://tuxun.fun/match?tab=world>（脚本需要在页面脚本之前打 WebGL 抓图补丁）。
4. 左上角出现「StreetCLIP 助手」面板；状态显示「244 国 · 就绪」表示已连上本地服务。

脚本只向 `127.0.0.1:8765` 发送截图，不会上传到任何外部服务器。

## 使用

1. 启动本地服务，等面板变成绿色「就绪」。
2. 进入世界模式对局。对手点完后，你看到街景、15 秒倒计时开始。
3. 按 **F8**（或点「开始预测」）。
4. 脚本抓图 → 预测 → 显示 Top-3 → 自动点预测位置。
5. **检查地图上的标记，然后自己点确认按钮（当前界面是「选择位置」，部分界面是「确定选择」）。** 找不到按钮时，脚本会给它加 3 秒绿色描边。

面板上的 Top-3 可以直接点击换一个候选落点。取消勾选「预测后自动在地图上落点」就只显示结果，不自动点击。

## 测试与调参

```bash
python scripts/smoke_test.py samples/nagasaki.jpg samples/sanfrancisco.jpeg --compare-prompts
```

样图不入库，把文件名换成你自己的截图。脚本会依次比较三种文本模板，打印 Top-K 国家、代表城市、概率和中位延迟。StreetCLIP 的模型卡用的是裸国家名，但训练时见过 `Location: A Street View photo in the region of ... in <country>` 这类 caption。开发时用的两张本地样图上，`Location:` 模板的 top-1 是 94.5% / 76.4%，裸国家名是 57.6% / 24.9%，所以默认用前者；样本很少，建议用自己的截图再测。选定后：

```bash
STREETCLIP_PROMPT="Location: A Street View photo in {country}" python -m server.main
```

重新生成国家数据（需要联网下载 GeoNames，已生成的文件在仓库里）：

```bash
python scripts/build_countries.py
```

## 已知限制

- 只能预测国家，坐标是国家内最大城市的固定点，不是街景真实位置。
- 中国、印度不在训练数据里，不要指望这两个国家。
- 抓图依赖脚本在页面加载前强制 WebGL `preserveDrawingBuffer`。装完/更新脚本没刷新、或补丁被其他扩展覆盖时会报“画布是黑的”，此时手动玩即可。
- 答题地图的发现依赖页面内部结构（React fiber / 地图库实例），图寻前端更新后可能失效。
- 确认按钮的文字随模式和前端版本变化（当前世界模式是「选择位置」，部分界面是「确定选择」）；脚本只负责高亮提醒，找不到时手动点即可。
- 只支持世界模式；中国模式不支持。
- 脚本不会自动确认，也不会自动开始下一局。

## 故障排查

**面板显示「模型未连接」**

```bash
curl http://127.0.0.1:8765/health
```

服务没启动、端口被占用，或浏览器拦截了 localhost 请求。看浏览器 Console 是否有 CORS / Private Network Access 报错。

**「街景画布是黑的」**

先确认装好/更新脚本后**刷新过页面**（脚本要在 `document-start` 打 WebGL 补丁）。如果还黑，在 Console 里确认街景确实是 `<canvas>`；如果是瓦片 `<img>` 拼的，当前抓图方案不适用。

**「没找到答题地图」**

地图不是 MapLibre/Leaflet/Google Maps，或地图实例藏得太深。脚本会退回华为瓦片反算；如果还失败，Top-3 仍会显示，可以手动落点。欢迎带 Console 输出提 issue。

**「目标不在当前地图视野内」**

先把答题地图缩小到能看见目标国家，再按 F8。

**预测很慢**

把 `STREETCLIP_THREADS` 调到物理核心数附近；首次启动包含加载和预热，之后单张约 2–3 秒（CPU，6 线程）。

## 数据与许可证

- 代码：[MIT](LICENSE)
- StreetCLIP 权重：CC BY-NC 4.0，**不包含在本仓库中**
- 国家/城市数据：[GeoNames](https://www.geonames.org/)（CC BY 4.0），经 `scripts/build_countries.py` 生成
- 中文国名：[Babel](https://babel.pocoo.org/)（BSD 3-Clause）

`server/data/countries.json` 是 GeoNames 的衍生数据，再分发时请保留上述署名。
