# CarPlay 整屏镜像到仪表（原型，未实车验证）

把整个 CarPlay 界面（地图/音乐/电话/应用网格）镜像到 iDrive 7 全液晶仪表，
无车速伴侣应用，车速/档位看原厂底部条或 HUD。行车可用设计，但**未经实车验证，不要直接上路依赖**。

## 原理
`winston-grabber` 抓中控整屏（1920×720 BGRA）→ 降采样转 YUV420 →
`cluster-render` panel 视频层。CarPlayManager.onScreenChange 做门控：
CarPlay 在前台才镜像，切回宝马菜单自动隐藏恢复原仪表。无布局检测，
任意 CarPlay 界面都镜像。

仪表 panel 实际是 1920×720（与中控同尺寸），1632 是地图流宽度。
两种比例模式（控制 socket 切换，默认 contain）：
- `contain`：整图等比缩到 1632×612 居中，底部条保留原厂信息（车速/档位），不裁内容。
- `crop`：铺满 1920×720，底部条分三段绘制，避开档位字母窗（x1380–1460, y≥652），防黑框。

无车速叠加层、无伴侣应用：默认 contain 模式底部条保留原厂信息，车速/档位在原厂底部条可见，也可看 HUD；crop 模式铺满时车速看 HUD。

## 性能预算
- 质量阶梯：1280×480@5fps 起（约 4.6 MB/s 上限口径，contain 实际约 3.3 MB/s），
  cluster-render budget 事件触发自动降档（1152×432 → 960×360 → 降帧）。
- 目标 ≥5 fps；抓屏本身在底座项目实测 3–6 fps，是主要瓶颈。
- 内存：捕获帧 5.5 MB + atlas 约 0.7 MB×层数，常驻 <20 MB。
- CPU：主机实测转换 8 ms/帧，车机 Atom 预计 30–80 ms/帧（未实测）。

## 安装（MGU Store 更新源）
1. 先卸载 `waze-on-cluster` 与 `carplay-map`（同占仪表槽位，activate 会拒绝共存）。
2. 确认已装 `cluster-render`（本源依赖它，不随包分发）。
3. 车机打开 MGU Store → Sources（软件源）→ 添加源，填 `Wusijied/carplay-mirror`，刷新列表。
4. 只安装工具 `carplay-mirror`（CarPlay whole interface -> cluster），
   无伴侣应用、无需 kit 打包；车速看原厂底部条/HUD。
5. 长按音量旋钮约 30 秒重启主机，连接 CarPlay，仪表应出现整屏镜像。
6. 先按下方实车测试清单停车测试，确认警告灯可见后再低速试。

控制（车机上）：向 `/dev/shm/carplay-mirror/ctl.sock` 发 JSON 行：
`{"cmd":"disable"}` / `{"cmd":"enable"}` / `{"cmd":"mode:crop"}` / `{"cmd":"mode:contain"}` / `{"cmd":"status"}`。

## 回滚
Store 里卸载 `carplay-mirror` 即可（systemd unit 随包移除，镜像层消失，
原仪表恢复）。紧急停用：`systemctl stop carplay-mirror` 或发 `disable`。

## 未验证项（必须实车确认）
- winston-grabber 在你的固件上抓屏权限与参数（`-s center -n 1`，BGRA 顺序）。
- CarPlayManager SOME/IP 接口在你的车上是否可用（gate 失败时镜像保持隐藏，不会误显示）。
- cluster-render 版本对 panel 视频层/contend 的支持与实际带宽上限。
- 档位窗坐标 x1380–1460/y652 是否与你的仪表变体一致（黑框检查）。
- 警告灯是否会被镜像层遮挡（KOMBI 原厂警告的绘制层级未知）——**行车前必须确认**。
- 长时间运行的 CPU/温度/休眠耗电。

## 实车测试清单
停车阶段：
1. 安装后重启，确认原仪表正常、无黑框、警告灯自检可见。
2. 连 CarPlay，依次打开地图/音乐/电话/应用网格，仪表应整屏跟随。
3. 切回宝马菜单，镜像应消失、原仪表恢复；再切回 CarPlay 应恢复。
4. contain/crop 两模式各看一遍：裁切、黑边、档位字母、原厂底部条车速是否可见。
5. 断开手机，镜像应隐藏；重连恢复。
6. 看日志帧率与 budget 事件：`journalctl -u carplay-mirror -f`。
低速阶段（空旷场地，副驾观察）：
7. contain 模式原厂底部条车速/档位在 0/20/40 km/h 是否清晰可见。
8. 转向灯、远光、档位切换时警告/指示是否可见。
9. 连续运行 30 分钟看卡顿、掉线、主机温度与重启。
任一项异常：发 `disable` 或卸载，回滚到原仪表。

## 许可
原型代码 MPL-2.0。底座思路来自 Brusk-eng/carplay-map-cluster（MPL-2.0，
本原型为重新实现，未复制其代码）；cluster-render 为 GPL-3.0-or-later，
运行时加载车上已安装的客户端，不随包分发。
