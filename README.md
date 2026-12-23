# CarPlay 整屏镜像到仪表（原型，未实车验证）

把整个 CarPlay 界面（地图/音乐/电话/应用网格）镜像到 iDrive 7 全液晶仪表，
无车速伴侣应用，车速/档位看原厂底部条或 HUD。行车可用设计，但**未经实车验证，不要直接上路依赖**。

## 原理
`winston-grabber` 抓中控整屏（1920×720 BGRA）→ 降采样转 YUV420 →
`cluster-render` 视频层。CarPlayManager.onScreenChange 做门控：
CarPlay 在前台才镜像，切回宝马菜单自动隐藏恢复原仪表。无布局检测，
任意 CarPlay 界面都镜像。

## 显示位置：现有主题的 map 窗口（0.2.0 默认）
默认发 `map` 目标（1088×480 槽位），整屏等比缩进槽内（1088×408 居中），
与 Waze-on-cluster 同一条通道：工具写 waze 兼容状态文件
`/run/waze-on-cluster/status.json`，Cluster Themes 把镜像 host 进主题现有的
地图窗口（如 Sport Nav 的地图窗），主题表盘/读数画在镜像之上。
**不需要新主题、不合并主题**：在主题设置里开启地图显示（Map tab 的
「Show Waze map inside the theme」类开关），连 CarPlay 后镜像直接出现在
map 位置。页面文案仍写 Waze，是主题侧文案，实际显示的是整屏 CarPlay。
代价是清晰度：1920×720 → 槽内 1088×408 → 窗口放大，文字比整屏直发糊。

整屏模式保留（控制 socket `target:panel` 切换，`target:map` 切回）：
仪表 panel 1920×720，`contain` 整图缩到 1632×612 底部留原厂条，
`crop` 铺满且底部条避开档位字母窗（x1380–1460, y≥652）防黑框。
不用主题时用 panel 模式；与主题同开会抢同一平面，不要同开。

无车速叠加层、无伴侣应用：map 模式车速看主题读数/原厂底部条/HUD。

## 性能预算
- 质量阶梯：map 模式 1088×408@5fps 起（约 3.18 MB/s），panel 模式
  1280×480@5fps 起（约 4.61 MB/s）；cluster-render budget 事件触发自动降档。
- 目标 ≥5 fps；抓屏本身在底座项目实测 3–6 fps，是主要瓶颈。
- 内存：捕获帧 5.5 MB + atlas 约 0.7 MB×层数，常驻 <20 MB。
- CPU：主机实测转换 8 ms/帧，车机 Atom 预计 30–80 ms/帧（未实测）。

## 安装（MGU Store 更新源）
1. 先卸载 `waze-on-cluster` 与 `carplay-map`：同占 map 槽位与状态文件，
   activate 会拒绝共存（镜像顶替它的位置进主题 map 窗）。
2. 确认已装 `cluster-render`（本源依赖它，不随包分发）。
3. 车机打开 MGU Store → Sources（软件源）→ 添加源，填 `Wusijied/carplay-mirror`，刷新列表。
4. 只安装工具 `carplay-mirror`（CarPlay whole interface -> cluster），
   无伴侣应用、无需 kit 打包；车速看原厂底部条/HUD。
5. 长按音量旋钮约 30 秒重启主机；在 Cluster Themes 设置里开启地图显示，
   切到带地图窗的主题（如 Sport Nav），连接 CarPlay，镜像应出现在 map 位置。
6. 先按下方实车测试清单停车测试，确认警告灯可见后再低速试。

控制（车机上）：向 `/dev/shm/carplay-mirror/ctl.sock` 发 JSON 行：
`{"cmd":"disable"}` / `{"cmd":"enable"}` / `{"cmd":"target:map"}`（默认，进主题 map 窗）/
`{"cmd":"target:panel"}`（整屏）/ `{"cmd":"mode:crop"}` / `{"cmd":"mode:contain"}` / `{"cmd":"status"}`。

## 回滚
Store 里卸载 `carplay-mirror` 即可（systemd unit 随包移除，镜像层消失，
原仪表恢复）。紧急停用：`systemctl stop carplay-mirror` 或发 `disable`。

## 未验证项（必须实车确认）
- winston-grabber 在你的固件上抓屏权限与参数（`-s center -n 1`，BGRA 顺序）。
- CarPlayManager SOME/IP 接口在你的车上是否可用（gate 失败时镜像保持隐藏，不会误显示）。
- cluster-render 版本对 map host 通道（host_layers）的支持：主题 host 后镜像是否进窗、状态文件 hosted 时序、切主题闪烁/残留。
- cluster-render 版本对 panel 视频层/contend 的支持与实际带宽上限（panel 模式）。
- 档位窗坐标 x1380–1460/y652 是否与你的仪表变体一致（黑框检查）。
- 警告灯是否会被镜像层遮挡（KOMBI 原厂警告的绘制层级未知）——**行车前必须确认**。
- 长时间运行的 CPU/温度/休眠耗电。

## 实车测试清单
停车阶段：
1. 安装后重启，确认原仪表正常、无黑框、警告灯自检可见。
2. 主题开启地图显示、切 Sport Nav，连 CarPlay 依次打开地图/音乐/电话/应用网格，
   主题 map 窗内应整屏跟随，主题表盘/读数在镜像之上。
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
运行时加载车上已安装的客户端，不随包分发。
