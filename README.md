# CarPlay 整屏镜像到仪表（原型，未实车验证）

把整个 CarPlay 界面（地图/音乐/电话/应用网格）镜像到 iDrive 7 全液晶仪表，
无车速伴侣应用，车速/档位看原厂底部条或 HUD。0.4.0 起带车机中文设置应用。行车可用设计，但**未经实车验证，不要直接上路依赖**。

## 原理
`winston-grabber` 抓中控整屏（1920×720 BGRA）→ 降采样转 YUV420 →
`cluster-render` 视频层。CarPlayManager.onScreenChange 做门控：
CarPlay 在前台才镜像，切回宝马菜单自动隐藏恢复原仪表。无布局检测，
任意 CarPlay 界面都镜像。

## 显示位置：现有主题的 map 窗口（默认）
默认发 `map` 目标（1088×480 槽位），0.2.1 起默认填满模式（见下「清晰度」），
与 Waze-on-cluster 同一条通道：工具写 waze 兼容状态文件
`/run/waze-on-cluster/status.json`，Cluster Themes 把镜像 host 进主题现有的
地图窗口（如 Sport Nav 的地图窗），主题表盘/读数画在镜像之上。
**不需要新主题、不合并主题**：在主题设置里开启地图显示（Map tab 的
「Show Waze map inside the theme」类开关），连 CarPlay 后镜像直接出现在
map 位置。页面文案仍写 Waze，是主题侧文案，实际显示的是整屏 CarPlay。

整屏模式保留（控制 socket `target:panel` 切换，`target:map` 切回）：
仪表 panel 1920×720，`contain` 整图缩到 1632×612 底部留原厂条，
`crop` 铺满且底部条避开档位字母窗（x1380–1460, y≥652）防黑框。
不用主题时用 panel 模式；与主题同开会抢同一平面，不要同开。

无车速叠加层、无伴侣应用：map 模式车速看主题读数/原厂底部条/HUD。

## CarPlay 状态栏裁掉（0.3.1，默认）
镜像源裁切先去掉左侧 CarPlay 状态栏（图标 dock），再缩放填槽：
默认裁 140px。依据：底座项目 Brusk-eng/carplay-map-cluster 在同一
1920×720 抓屏上的 Dashboard 地图裁切从 x=140 起，即内容区在 dock
右侧；公开资料无苹果官方 dock 像素宽，140 是估值、**需实车确认**，
不对就调：控制 socket `sidebar:width:N`（0–480），`sidebar:on`
保留状态栏（0.3.0 行为），`sidebar:off` 恢复裁掉（默认）。
裁后内容区 1780×720，几何变化：
- map 填满（默认）：源 1632×720 取 x214–1846，缩放比 0.667 不变，
  状态栏全去、右侧裁 74px、内容左侧裁 74px，清晰度与 0.3.0 持平
  但画面不再被 dock 占宽。
- map 等比：1780×720 → 1088×440，缩放比 0.611（原 0.567，
  线性分辨率 +7.8%），上下黑边各 20px。
- panel 等比：1592×644；panel 铺满：源 1780×668 上下各裁 26px。
- HUD 转向卡裁切框左缘随之校正到内容区起点（默认框
  x130–650 → x140–650），地图框 x700 起不受影响；调
  `sidebar:width` 时 HUD 框自动跟随。
带宽不变（阶梯未动）：map 填满 4.49 + HUD 0.43 ≈ 4.92 MB/s。

## 清晰度（0.2.1）
缩放链：中控 1920×720 → map 槽 1088×480 → 主题 hole 窗口。主题 host 是按
槽像素 1:1 取图（如 Sport Nav 窗 1188×448 显示槽图放大 1.09 倍，Sport 窗
860×450 裁槽两侧），没有第二次大缩放；损失主要在抓屏→槽这一步。优化：
- **填满模式（默认，`mode:crop`）**：抓屏中央裁到槽比例 1632×720（左右各裁
  144px、共 -15% 内容，CarPlay 左侧图标栏可能被裁掉一部分）填满 1088×480，
  缩放比 0.667，比整屏缩进的 0.567 高 18% 线性分辨率，且无上下黑边。
  `mode:contain` 切回整屏不裁（1088×408 居中、上下黑边）。
- **盒式平均采样**：0.2.0 是最近邻采样，文字锯齿破碎；0.2.1 每输出像素取
  源图 2×2 盒式平均，这是清晰度提升最大的一项。
- **亮度轻锐化**：Y 平面 unsharp 0.35，补盒式平均和 4:2:0 色度软化的边缘。
  视频 atlas 格式被 cluster-render 固定为 YUV 4:2:0，无 4:4:4 可用，彩色
  小字边缘仍受色度限制，可读性靠亮度通道。
- 帧率：填满模式 1088×480@6fps（约 4.49 MB/s，上限约 5.5 留余量），
  budget 事件自动降档。槽图与 hole 像素对齐（整槽 1:1 发图，无二次缩放）。
- 想要最清晰切 `target:panel` 整屏模式：1632×612（contain）或 1920×720
  铺满（crop），像素是 map 槽的约 2 倍；代价是与主题抢同一平面，
  不能和主题同开、没有主题表盘叠加。

## 性能预算
- 质量阶梯：map 填满 1088×480@6fps 起（约 4.49 MB/s），map 整屏
  1088×408@5fps（约 3.18 MB/s），panel 1280×480@5fps 起（约 4.61 MB/s）；
  cluster-render budget 事件触发自动降档。
- 目标 ≥5 fps；抓屏本身在底座项目实测 3–6 fps，是主要瓶颈。
- 内存：捕获帧 5.5 MB + atlas 约 0.75 MB×层数，常驻 <20 MB。
- CPU：主机实测填满模式转换（盒式+锐化）约 11 ms/帧，车机 Atom 预计
  40–90 ms/帧（未实测），6fps 帧预算 166 ms 内。

## 安装（MGU Store 更新源）
1. 先卸载 `waze-on-cluster` 与 `carplay-map`：同占 map 槽位与状态文件，
   activate 会拒绝共存（镜像顶替它的位置进主题 map 窗）。
2. 确认已装 `cluster-render`（本源依赖它，不随包分发）。
3. 车机打开 MGU Store → Sources（软件源）→ 添加源，填 `Wusijied/carplay-mirror`，刷新列表。
4. 安装两个组件：工具 `carplay-mirror`（CarPlay whole interface -> cluster）
   和设置应用 `CarPlay 镜像`（carplay_mirror，Store 用仓库内 kit 构建）。
5. 长按音量旋钮约 30 秒重启主机；在 Cluster Themes 设置里开启地图显示，
   切到带地图窗的主题（如 Sport Nav），连接 CarPlay，镜像应出现在 map 位置。
6. 先按下方实车测试清单停车测试，确认警告灯可见后再低速试。

## 0.4.4 前台判定兜底 + 图层自愈（实车：诊断前台否/hosted是/status idle，map 窗仍无画面）
- **前台判定**：gate 事件载荷多形状解析（字符串/枚举/对象字段），
  解析不了只记日志不误读 NATIVE；原始事件与计数进诊断。
- **抓屏兜底**：gate 卡在 NATIVE 时每秒探一帧，CarPlay dock 签名
  （左栏近黑+饱和图标）连续 2 帧即判定前台镜像，dock 消失约 3 秒
  隐藏；真 gate 事件随时覆盖。status showing 只看有效前台、不等
  hosted，避免与主题开窗条件死锁。
- **hosted 残留清除**：重建图层/切 NATIVE 时 hosted 清零，旧图层
  的 hosted 不再冒充新图层已进主题窗。
- **图层自愈**：`no such layer` 拒绝计数，set/frame 被拒 2 秒后
  重建图层重新 offer（15 秒退避防闪烁）；drop 跳过已知死图层。
- **诊断行第二行**：status 写入/末帧距今秒数、拒绝计数、主题
  want（host 事件）、前台来源 gate/补、gate 事件数。
- **图标**：iconGlyph 改 gauge 图形，标题栏不再是红色「象」字
  （旧图标缓存需更新后重启才换）。

## 0.4.3 亮度 + 仪表不投继续修（实车：HUD 不闪、仪表 map 窗无画面）
- **亮度**：设置应用新增「仪表亮度」「HUD 亮度」，50–150% 步进 10，
  即时生效、持久化。线性增益（Y 平面 + 色度绕 128 缩放），折进转换
  循环无额外一遍；HUD 先压黑再增益，0→0 黑底保持纯黑不发灰。
  控制 socket：`brightness:N` / `hudbrightness:N`；旧配置默认 100%。
- **map 图层位置修正**：图层改发主题 MAP_SLOT 原点 (416,120)（与
  waze-on-cluster 生产者图层一致）。此前发在 (0,0)，主题 host 按槽
  像素裁 src 区域，取图对不上。修正后主题没运行时，原厂中央
  「地图视图」也能直接显示槽内镜像作兜底。
- **host 兜底重试**：showing 但 20 秒未 hosted 时每 30 秒重建一次
  图层重新offer（远离旧 3 秒重建闪烁）。主题应用没运行/地图显示
  没开时无 host 可落，靠原厂中央地图视图兜底。
- **设置页诊断行**：帧计数、前台、hosted、host_layers、status
  文件摘要；帧在发但未 hosted 时提示确认主题运行/地图已开/主题
  已更新（蓝色五边形+大 P 是旧主题未等视频切窗的症状，主题需
  0.23.2+）。拍照回传诊断行即可定位卡在哪一步。

## 0.4.2 修复（实车：只投 HUD、仪表不投、HUD 闪烁）
- 根因一：设置应用每 3 秒推一次配置，工具每次都重建全部图层——HUD
  每 3 秒闪一下，map 层反复重建使主题 host 握手（hosted）永远立不住，
  仪表 map 窗不投。改为配置未变直接忽略，不重建图层。
- 根因二：map 生产者图层未带 `hosted` 标记，主题的 host 请求无法把
  镜像放进地图窗。已补 `hosted: true`。
- HUD 自动显隐加滞回：连续 3 帧判定一致才切换，显示后至少保持 4 秒，
  暗像素比例在阈值边界抖动不再闪烁。
- budget 事件只有阶梯真变化才重建图层。

## 0.4.1 修复
实车「镜像工具未运行」根因：工具启动时未声明变量在严格模式抛错退出，
控制 socket 未建立。已修复并加自愈：冲突/cluster-render 未装时工具不退出、
每 10 秒重试、日志写 /dev/shm/carplay-mirror/mirror.log、systemd
Restart=always；设置页顶部区分未安装/与 Waze 同用一窗/cluster-render
未装/未运行。注意：卸载「地图仪表显示」应用不等于卸载 waze-on-cluster
工具，冲突判定看工具目录；cluster-render 须保持安装。

## 设置应用（0.4.0）
车机应用列表打开「CarPlay 镜像」：中文设置页，旋钮转动选中、按下或触控
点选，改动即时生效。设置项：镜像开关、显示位置（仪表地图窗/整屏仪表）、
画面模式（填满/等比）、状态栏（裁掉/保留）、HUD 地图（自动/常开/关闭）、
HUD 大小、HUD 左右/上下位置。页面顶部回读工具实际状态（工具是否运行、
CarPlay 是否在前台、当前生效模式）；工具没装或没运行时会明确提示。
右上角「全部设置」是 kit 的原生设置列表（同一份设置，旋钮兜底）。
持久化两层：设置存在应用 data/settings.json；应用每次启动/改动把整份
配置发给工具控制 socket，工具另存 /var/lib/carplay-mirror/config.json
并在启动时加载，重启不丢。应用自启随车启动推送配置。

控制（车机上）：向 `/dev/shm/carplay-mirror/ctl.sock` 发 JSON 行：
`{"cmd":"disable"}` / `{"cmd":"enable"}` / `{"cmd":"target:map"}`（默认，进主题 map 窗）/
`{"cmd":"target:panel"}`（整屏）/ `{"cmd":"mode:crop"}` / `{"cmd":"mode:contain"}` / `{"cmd":"status"}` /
HUD：`hud:auto`（默认）/ `hud:on` / `hud:off` / `hud:size:80` / `hud:pos:0,-10` /
`hud:black:48` / `hud:crop:turn:130,24,520,300` / `hud:crop:map:700,0,1120,720` /
状态栏：`sidebar:off`（默认裁掉）/ `sidebar:on`（保留）/ `sidebar:width:140`。

## HUD 投屏（0.3.0，只投地图和转向卡）
默认开启，与仪表 map 镜像同时工作。HUD 不投整个界面：从抓屏画面裁转向卡
（默认框 x130,y24,520×300，按高德 CarPlay 左侧转向卡布局）+ 地图主体
（默认框 x700,y0,1120×720）合成一幅画面，发 cluster-render `hud` 目标
（800×480 槽位 0x323），显示在挡风玻璃可见窗（约 x120–680,y100–380）内：
转向卡左上、地图右侧，其余全黑（HUD 黑=透明，路面透出）。左下角
（x120–350,y235–380）保持全黑避让原厂 HUD 车速/限速/Sport 转速带。
- 视频 448×224@3fps，约 0.43 MB/s；与 map 填满 4.49 MB/s 合计约
  4.92 MB/s，在约 5.5 MB/s 上限内留余量。budget 事件先降 HUD 阶梯
  （降帧/降分辨率）再降仪表阶梯。
- 夜间压黑：亮度 ≤48 的像素压到纯黑（背景消失、只剩道路/路线/文字），
  `hud:black:N` 调阈值（0 关闭，白天觉得太暗就调小或关）。
- 非导航自动隐藏：默认 `hud:auto`，用转向卡区域暗像素占比判断是否在
  导航界面，音乐/应用网格时 HUD 自动隐藏。判断不完美（深色专辑图可能
  误判），`hud:on` 强制显示、`hud:off` 关闭、`hud:auto` 恢复自动。
- 裁切可调（分屏/全屏布局不同时）：`hud:crop:turn:x,y,w,h`、
  `hud:crop:map:x,y,w,h`；大小 `hud:size:30-100`，位置 `hud:pos:dx,dy`。
- 保护：HUD 连续出错 3 次自动禁用 HUD（不影响仪表镜像），`hud:auto`
  或 `hud:on` 重试。原厂 HUD 弹窗让路依赖 cluster-render 的 yield 机制，
  未实车验证。
- CPU：HUD 合成主机实测约 2 ms/帧，车机 Atom 预计 10–20 ms/帧，
  与仪表转换叠加仍在 6fps 帧预算内（未实测）。

HUD 测试（停车）：连 CarPlay 开高德导航，看 HUD 转向卡+地图位置、原厂
车速是否被遮、压黑效果；切音乐界面 HUD 应自动消失；`hud:off`/`hud:auto`
各试一遍；日志看 budget 是否先降 HUD。

## 回滚
Store 里卸载工具 `carplay-mirror` 与设置应用 `CarPlay 镜像` 即可（systemd unit
随包移除，镜像层消失，原仪表恢复）。紧急停用：`systemctl stop carplay-mirror` 或发 `disable`。

## 未验证项（必须实车确认）
- winston-grabber 在你的固件上抓屏权限与参数（`-s center -n 1`，BGRA 顺序）。
- CarPlayManager SOME/IP 接口在你的车上是否可用（gate 失败时镜像保持隐藏，不会误显示）。
- cluster-render 版本对 map host 通道（host_layers）的支持：主题 host 后镜像是否进窗、状态文件 hosted 时序、切主题闪烁/残留。
- cluster-render 版本对 panel 视频层/contend 的支持与实际带宽上限（panel 模式）。
- 档位窗坐标 x1380–1460/y652 是否与你的仪表变体一致（黑框检查）。
- 警告灯是否会被镜像层遮挡（KOMBI 原厂警告的绘制层级未知）——**行车前必须确认**。
- HUD：hud 目标在该 cluster-render 版本可用性、可见窗/原厂车速避让坐标、
  转向卡裁切框与实际高德布局对齐、非导航隐藏误判率、原厂弹窗让路、
  HUD 出错自动禁用是否够快（仪表重启迹象）。
- 状态栏实际宽度：默认裁 140px 是按底座项目裁切起点估的，实车看
  dock 是否裁干净/内容是否被多裁，不对用 `sidebar:width:N` 调。
- 设置应用：中文页在车机渲染器上的显示与旋钮/触控操作、应用自启推送
  配置、控制 socket 跨用户权限（工具 root 建 socket 并放宽 0666）、
  /var/lib/carplay-mirror 配置目录可写性。
- 长时间运行的 CPU/温度/休眠耗电。

## 实车测试清单
停车阶段：
1. 安装后重启，确认原仪表正常、无黑框、警告灯自检可见。
2. 主题开启地图显示、切 Sport Nav，连 CarPlay 依次打开地图/音乐/电话/应用网格，
   主题 map 窗内应整屏跟随且无左侧状态栏，主题表盘/读数在镜像之上；
   状态栏裁多了/没裁净就调 `sidebar:width:N`，`sidebar:on` 对照。
3. 切回宝马菜单，镜像应消失、主题地图窗关闭；再切回 CarPlay 应恢复。
4. 连切几个带地图窗的主题看闪烁/残留；target:panel 整屏模式单独看一遍
   （关主题或切无地图窗主题）：裁切、黑边、档位字母、原厂底部条车速。
5. 断开手机，镜像应隐藏；重连恢复。
6. 看日志帧率与 budget 事件：`journalctl -u carplay-mirror -f`。
低速阶段（空旷场地，副驾观察）：
7. map 窗内镜像文字可读性、主题车速读数在 0/20/40 km/h 是否清晰。
8. 转向灯、远光、档位切换时警告/指示是否可见。
9. 连续运行 30 分钟看卡顿、掉线、主机温度与重启。
任一项异常：发 `disable` 或卸载，回滚到原仪表。

## 许可
原型代码 MPL-2.0。底座思路来自 Brusk-eng/carplay-map-cluster（MPL-2.0，
本原型为重新实现，未复制其代码）；cluster-render 为 GPL-3.0-or-later，
运行时加载车上已安装的客户端，不随包分发。kit/ 与 oap-sdk/ 复制自
Wusijied/apps（kit 为 MIT，见 kit/LICENSE），用于 Store 在车上构建设置应用。
