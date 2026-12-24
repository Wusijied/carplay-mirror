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
1. 先卸载 `carplay-map`（另一个抓屏生产者，同占 map 槽位）。
   `waze-on-cluster`（Maps on Cluster）0.4.18 起可共存：它提供后台
   地图流，镜像按「仪表显示/HUD 显示」选项与之仲裁（见 0.4.18 节）；
   想要后台地图就装它（工具+应用，打开应用确认 Patched）。
2. 确认已装 `cluster-render`（本源依赖它，不随包分发）。
3. 车机打开 MGU Store → Sources（软件源）→ 添加源，填 `Wusijied/carplay-mirror`，刷新列表。
4. 安装两个组件：工具 `carplay-mirror`（CarPlay whole interface -> cluster）
   和设置应用 `CarPlay 镜像`（carplay_mirror，Store 用仓库内 kit 构建）。
5. 长按音量旋钮约 30 秒重启主机；在 Cluster Themes 设置里开启地图显示，
   切到带地图窗的主题（如 Sport Nav），连接 CarPlay，镜像应出现在 map 位置。
6. 先按下方实车测试清单停车测试，确认警告灯可见后再低速试。

## 0.4.18 后台地图 + 仪表/HUD 显示来源选项
- 后台地图流不是抓屏能拿到的：CarPlay 第二屏地图流由 Maps on Cluster
  （`waze-on-cluster` 工具）打补丁解锁、解码后画同一 map 目标。本工具
  不产生该流，只做仲裁共存（不再拒绝与它同装）。
- 设置新增「仪表显示」「HUD 显示」：镜像 / 导航地图（后台地图流），
  两边可分别选。选镜像时 CarPlay 在前台显示镜像，切到后台（宝马
  菜单/其他应用）自动让出图层与状态文件，后台地图接管；选导航地图
  时该面常驻后台地图。让出是整层 drop（隐藏的 hosted 层可能仍占
  主题窗），回来时重建。
- 前提：车上装 Maps on Cluster（工具 `waze-on-cluster` + 应用，打开
  确认 Patched）且导航应用发送第二屏流（高德/Waze/Google/Apple
  Maps 等）；没装时选导航地图/切后台该面无画面，设置页顶部会提示
  未安装地图应用。HUD 后台地图还需在 Maps on Cluster 应用里开启
  HUD 地图。后台地图信息不如镜像全（转向卡/ETA/车道以该流为准）。
- 未实车验证：两生产者 host 仲裁、状态文件让出时序、切前台/后台
  重建闪烁需实车确认。

## 0.4.17 HUD 常显默认（用户：音乐播放界面也要显示）
- HUD 默认模式自动 → **常显**：CarPlay 在前台就整幅投 HUD，导航/音乐/主页都显示，不做导航判定隐藏；切回宝马原生仍隐藏。设置页「HUD 模式」可选常显/自动（只导航）/关闭。
- 已存的旧自动设置做一次性迁移到常显（之后自己改回自动也保留，不再强制）。
- 0.4.16 防黑闪修复保留。

## 0.4.14 HUD 再放大 + 降档不糊（实车：影像应比现在大；启动清晰之后变模糊）
- **可见上限**：HUD 画布 800×480，风挡可见窗约 x120..680、y100..380 = 560×280，这就是物理上限，画面填满它。HUD 大小默认 120% → **160%**（画面约 896×362，填满窗高、两侧裁边），上限 160% → **240%**（继续放大裁边由用户选）；位置居中偏上。已有设置保存旧值时在设置页把 HUD 大小拉到 160 起步。
- **降档根因**：旧 budget 处理只降不升，HUD 阶梯还降分辨率（560→448→336），运行中一次 budget 事件就糊到熄火。现 HUD 阶梯只降帧率（560×280@4/3/2/1，分辨率永不降）；budget 每次从最高档重算，cap 恢复自动升回；无恢复事件时每 45 秒探升一档（被打回则抑制 5 分钟）。
- **带宽优先保 HUD**：超 cap 先降仪表 map 帧率，HUD 帧率最后降。
- 设置页诊断第二行显示当前档位：`档 仪N/HUDN 560x280@F`。

## 0.4.12 HUD 放大 + 清晰度（实车：整个界面通了但有点模糊）
- **atlas 原生分辨率**：HUD 视频 448×224 → 560×280，与可见窗 560×280 一比一，不再放大 1.25 倍；阶梯 560×280@4fps 起（声明约 0.90 MB/s，budget 事件先降 HUD），与 map 填满合计声明约 5.39 MB/s、上限约 5.5 内，实际 HUD 帧率受抓屏/仪表帧率分频。
- **默认放大**：HUD 大小默认 120%（画面约 672×272，近填满窗高、两侧裁边），上限放宽到 160%（溢出裁边由用户选）；100% 仍是整屏等比不裁。位置默认居中偏上（上下 -10）避车速。已有设置保存的是旧值时，在设置页把 HUD 大小拉到 120–160。
- **采样/锐化**：2×2 盒式采样按输出像素源足迹展开（HUD 1780→560 约 3.18 倍缩，旧相邻像素采样欠采样锯齿），HUD luma unsharp 0.35 → 0.65。色度仍为 cluster-render 固定 YUV420 半分辨率，彩色小字边缘有物理上限。
- auto 判定、音乐/主屏幕隐藏、亮度/位置设置不变。

## 0.4.11 HUD 整屏镜像（用户：要整个地图界面，不要只截一半；左下角不显示）
- HUD 源改为整个 CarPlay 界面（去 dock 后全宽 1780×720）等比 contain 进 HUD 窗（560×226 居中），不裁地图半边、不掩左下角，导航卡/ETA/车道都在画面里。
- auto 判定不变：只导航显示，音乐/主屏幕隐藏；大小/位置/亮度保留。

## 0.4.10 仪表 map 窗对齐到底（实车：镜像偏右、左侧大块黑）
- **根因**：map 图层在槽内又发了 x=416（0.4.3 起），与 cluster-render 把槽放上仪表的位置 (416,120) 重复计算。照片黑块宽度与 416−主题 src_x 吻合（Aero hole src_x=224，黑 192px≈hole 宽 30%）。
- 图层改回 map target 原点 (0,0) 整槽 1088×480；contain/fill 都左右贴边，主题 host 按槽像素取图不再错位。合成预览验证 Aero/Cavallino hole 全幅有图。
- 含 0.4.9 HUD 地图铺满全宽（只避底部车速/限速区）。

## 0.4.9 HUD 地图铺满全宽（实车：只在右半边、左半边空着）
- HUD 地图默认铺满整个 HUD 可见宽度（560 窗口宽 / 448 atlas），不再右半边+左留黑；宽高比靠纵向裁剪源图保持（1120×560），不拉伸。
- 只避底部原厂车速/限速区：左下角掩黑透出原厂车速，其余全宽显示。auto 判定、音乐/主屏幕隐藏、大小/位置/亮度设置保留（大小默认 100% 全宽，调小居中）。

## 0.4.8 HUD 只投地图（用户：导航卡高德已投送原厂 HUD，不需要重复）
- HUD 去掉转向卡裁剪合成，只放地图区（330×212 保持比例、右侧垂直居中），无拼接黑线；左侧留黑给原厂转向卡/车速。
- auto 判定不变：仍用转向卡特征检测导航（只检测不显示），音乐/主屏幕隐藏；HUD 大小/位置/亮度设置保留。

## 0.4.7 HUD 宁缺毋滥 + map 槽整槽对齐（实车：音乐页 HUD 压扁黑线、仪表 map 窗偏右左侧黑）

- HUD auto 收紧：高德强特征全命中才显示（暗均匀转向卡+亮箭头文字、两区低饱和、无图标网格）；大面积高饱和红色（音乐专辑页）一票否决且立即隐藏不等最短保持；显示需连续 4 帧确认。不确定=隐藏。
- map 图层永远整槽 416,120,1088×480，atlas 永远 1088×480（降级只降帧率不降像素）；contain 黑边画进 atlas 内部。旧版 contain 图层 1088×408 偏移、降级档像素更小，与主题 host 按槽像素取图错位，画面偏右、左侧黑。
- 宽高比全链断言：map fill/contain、HUD 窗口/atlas/两区裁剪比例一致；接缝列逐列断言无黑柱。

## 0.4.6 前台判定收紧（实车：整个车机原生页面被投屏、时显时不显）
- **根因**：0.4.4 抓屏兜底签名太宽（左栏暗+有饱和样本），宝马原生
  页面也命中，且兜底与 gate 抢权、边界抖动导致时显时不显。
- **严格签名**：dock 近黑 + 饱和图标 限定在图标列且分布 ≥3 个
  纵向带 + dock 顶部时间/状态亮区，须同时满足；宝马原生页眉分隔线
  （横贯全宽的浅色低饱和行）一票否决；不确定宁可隐藏。
- **gate 优先**：兜底只在 gate 不可用或 25 秒无 gate 事件时启用，
  新鲜的 gate NATIVE 永不被抓屏猜测覆盖。
- **慢进快出滞回**：连续 4 次探帧确认才显示；显示后逐帧复核，
  3 次不命中（原生判定双倍）即隐藏，最短保持 1.5 秒防单帧闪烁。
- 诊断行前台来源显示 gate/补；合成帧测试覆盖 CarPlay 主屏幕/导航、
  宝马菜单/设置页、弱签名、边界交替不抖。
- **HUD 拼接缝**（实车转向卡与地图间竖黑线+横向拉伸条纹）：两裁剪
  区源头连续（转向卡右缘=地图左缘 x700，不再缺一段路）、显示矩形
  按源宽高比（转向卡 238×108、地图 330×212，旧版横向压缩）、转向卡
  重叠地图 8px 并羽化混合（亮度+色度），无黑缝无灰带。

## 0.4.5 HUD 导航判定收紧（实车：主屏幕图标被投到 HUD、音乐图标裁切错位）
- **多特征判定**：旧判定只看转向卡区暗像素比例，深色壁纸主屏幕被
  误判导航，裁剪框套到图标网格上。新判定须同时满足：转向卡区为
  暗色均匀色块（主色占比高）且有适量亮色箭头/距离文字、两裁剪区
  饱和度低、无图标网格签名（高饱和亮色样本分布在多个横向带）。
- **非导航隐藏**：auto 模式主屏幕/音乐页/深色壁纸 HUD 完全隐藏；
  常开模式仍只投转向卡+地图裁剪区。滞回（3 帧一致+最短显示 4 秒）
  保留。合成帧测试覆盖导航/夜间导航/主屏幕/音乐/深色壁纸。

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

## 0.5.0 GPL merge: one project, mirror + background map

Since 0.5.0 this repository is a single GPL-3.0-or-later project that
contains both producers:

- `native/carplay-mirror` + `apps/carplay_mirror` — whole-interface
  CarPlay mirror (cluster map window / panel / HUD, HUD always-on).
- `native/waze-on-cluster` (0.21.1) — background CarPlay second-screen
  map stream, copied from robertnisipeanu/idrive-apps commit `1c96bd5`
  (GPL-3.0-or-later, Copyright Robert Nisipeanu; upstream LICENSE files
  kept in place, source unmodified).
- `native/cluster-render` (0.11.0) — shared renderer both producers draw
  through, copied from the same upstream commit (GPL-3.0-or-later).

Install: add this repository as an update source and install
carplay-mirror; its `requires` pull in waze-on-cluster and
cluster-render from the same source, so one source installs the whole
stack. Per-surface source choice (仪表显示 / HUD 显示: 镜像 / 导航地图)
and background fallback arbitration work as in 0.4.18.

Build note: waze-on-cluster/cluster-render are native C++ and build via
`make target` in their directories using the upstream Docker toolchain
(Ubuntu 18.04 amd64); the store builder runs each component's declared
build. They were not compiled in the merge environment (no Docker).
Card fonts are stored base64-encoded (`fonts/*.font.b64`, decoded by
`make target`); upstream binary test fixtures
(`native/waze-on-cluster/test/data/*.h264`, `*.rtp`) are not included.
