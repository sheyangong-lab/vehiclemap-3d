# VehicleMap 3D

把 Sable 物理结构投射到 BlueMap 的 NeoForge 服务端模组 + BlueMap 前端扩展。

改造自 [VehicleMap 1.0.0](#致谢与许可)（MIT），Minecraft 1.21.1 / NeoForge 21.1.x / BlueMap 5.7 / Sable 2.0.6。

![离线导出的飞机模型与风帆螺旋桨](docs/preview-model-iso.png)

![离线俯视预览](docs/preview-model-top.png)

## 功能

- **真实方块模型投射**：服务端导出已加载 Sable sub-level 的方块几何、方块状态属性与实时
  位置/姿态，BlueMap webapp 用 Three.js 渲染为模型 mesh，替代原来的绿色三角形标记。
- **载具判定与连接体分组**：按 Sable 连接链及分组计算，整组不同方块 ID 材料数 ≥4
  （`MIN_VEHICLE_MATERIALS=4`）才输出。组内每个物理体保留独立 mesh，环/标签/POI/玩家列表项
  按组合并。
- **POI 与指南针**：远距离显示 BlueMap 感叹号 POI；拉近后隐藏 POI，在俯视/2.5D/3D 所有视角
  显示绿色指南针环与信息标签（名称、速度、朝向、材料种数、方块数、连接体数）。指南针环
  含双外环、细内环、5° 刻度、15°/45°/90° 加粗刻度、N/E/S/W 与角度标度；箭头按模型局部
  `-Z` 作为前向。
- **方块模型与材质**：`tools/build_materials.py` 扫描 BlueMap 客户端 jar 和模组 jar
  （含嵌套 jarjar），解析 blockstate → 父模型链、variants/multipart、`neoforge:composite`、
  `neoforge:obj` + MTL，生成运行时材质清单、每方块模型 JSON 与贴图目录。前端按 live
  palette 懒加载并用 `props` 选择实际变体；浏览器内合成贴图 atlas，支持面 UV、元素旋转、
  blockstate 旋转、面剔除、UV lock、tintindex、MapColor 染色与 alpha 镂空。Aeronautics
  静态螺旋桨叶片 partial 会合并进对应方块模型。
- **独立 contraption 附件**：除 Sable sub-level 外，还导出合格结构所在 plot 中已注册的
  `KinematicContraption`（Create 轴承/陀螺仪轴承等装配出的螺旋桨、转盘），输出到
  `live.json` 顶层 `attachments[]`。附件有独立模型、pose、线速度/角速度，跟随父组与地图维度
  显隐，不影响组统计、环、POI 或玩家列表项。
- **平滑运动预测**：前端轮询 `live.json`，根据服务端时间偏移用 `velocity` 和
  `angularVelocity` 外推，再指数平滑，减少 0.5 秒更新间隔造成的卡顿；位移/角度突变直接吸附。
- **玩家追踪列表**：每个合格结构注入一条伪玩家项，可点击跟随；支持俯视、2.5D、3D 视角，
  跟随期间保留用户旋转/缩放，拖拽、Esc、切视角/切地图或结构消失时自动停止。

## 环境要求

- Minecraft 1.21.1 + NeoForge 21.1.x
- BlueMap 5.7（依赖其 webapp 内部 API：`window.bluemap`、`window.BlueMap.Three` 等）
- Sable 2.0.6（运行时依赖 `sable$*` 接口与 Sable companion）
- 构建：Java 21+、Python 3、`unzip`、Eclipse ECJ 3.36.0 jar
- 测试：Node.js 18+
- 可选：Create / Aeronautics 及其它模组，用于导出对应的方块模型与材质

> BlueMap 内部 webapp API 变化可能导致前端失效；升级 BlueMap 后需要回归测试。

## 构建

```bash
cp local.env.example local.env
# 编辑 local.env，至少设置 MC_SERVER_DIR 和 ECJ_JAR
chmod +x build.sh
./build.sh
```

输出：`build/libs/VehicleMap-1.0.0-3d.jar`（包含 `META-INF/neoforge.mods.toml`）。

`build.sh` 默认从 `$MC_SERVER_DIR` 推断以下路径，也可在 `local.env` 中覆盖：

- `LIBS_DIR=$MC_SERVER_DIR/libraries`
- `MODS_DIR=$MC_SERVER_DIR/mods`
- `BLUEMAP_JAR=$MODS_DIR/bluemap-5.7-neoforge.jar`
- `SABLE_JAR=$MODS_DIR/sable-neoforge-1.21.1-2.0.6.jar`

脚本还会从 BlueMap 与 Sable jar 中解出内嵌的 `jarjar` 依赖（`bluenbt`、`flow-math`、
`sable-companion-common`）。模组版本不同时请修改 `build.sh` 中对应的 jar 文件名或环境变量。

## 生成方块模型与贴图

首次部署，或更新客户端/模组/方块后运行：

```bash
MC_SERVER_DIR=/path/to/minecraft/server python3 tools/build_materials.py
# 或显式指定：
python3 tools/build_materials.py \
  --client /path/to/bluemap/minecraft-client-1.21.1.jar \
  --mods /path/to/server/mods \
  --out build/materials
```

可选环境变量：`BLUEMAP_CLIENT_JAR`、`MODS_DIR`、`VEHICLEMAP_MATERIALS_OUT`。

输出（默认 `build/materials/`）：

- `materials.json`：v3 清单，记录方块数/贴图数和 `vehiclemap/models/`、`vehiclemap/tex/` 基础路径
- `models/<namespace>/<path>.json`：每个方块的模型数据（elements / OBJ 网格 / 材质与贴图引用）
- `tex/<namespace>/<path>.png`：被引用的原版/模组贴图

脚本只读 jar 并写入输出目录，不修改模组，也不删除已有文件。

## 安装与部署

以下路径按你的服务端目录调整；也支持在启动服务端时用
`-Dvehiclemap.modelOutput=/path/to/live.json` 覆盖 `live.json` 输出位置。

1. **安装模组 jar**：把 `build/libs/VehicleMap-1.0.0-3d.jar` 复制为服务端 `mods/VehicleMap-1.0.0.jar`。
2. **部署材质与模型**（BlueMap web 根目录，通常是 `bluemap/web/`）：

   ```bash
   WEB=/path/to/server/bluemap/web
   mkdir -p "$WEB/vehiclemap/models" "$WEB/vehiclemap/tex"
   cp build/materials/materials.json "$WEB/vehiclemap/materials.json"
   cp -a build/materials/models/. "$WEB/vehiclemap/models/"
   cp -a build/materials/tex/. "$WEB/vehiclemap/tex/"
   cp web/vehiclemap-3d.js "$WEB/js/vehiclemap-3d.js"
   for m in "$WEB"/maps/*; do
     mkdir -p "$m/assets/playerheads"
     cp web/vehiclemap-structure.png "$m/assets/playerheads/vehiclemap-structure.png"
   done
   ```

3. **加载前端脚本**：在 BlueMap webapp 配置中把 `js/vehiclemap-3d.js` 加入 `scripts`
   （可能是 `config/bluemap/webapp.conf` 和/或 `bluemap/web/settings.json`，按你的
   BlueMap 安装方式而定）。BlueMap 对静态脚本设置 24h 缓存，修改前端后请同步更新查询参数
   版本号，例如 `js/vehiclemap-3d.js?v=20261225-attach2`，并提升 `web/vehiclemap-3d.js`
   里的 `BUILD_VERSION`。
4. **重启服务端**：模组启动后按 tick 导出 `live.json`（默认相对服务端工作目录写入
   `bluemap/web/vehiclemap/live.json`）；材质/模型/JS 文件是静态资源，之后更新可热替换
   （但 JS 记得更新版本参数）。

## 数据文件

`live.json` 结构：

- `time`：服务端时间戳（毫秒，用于前端估计时钟偏移与运动外推）
- `bodies[]`：每个 Sable sub-level 物理体
  - `uuid`、`groupId`、`name?`、`dimension`、`origin`、`position`、`originOffset`、
    `rotation`（xyzw）、`scale`、`velocity`、`angularVelocity`
  - `blockCount`、`bodyMaterialCount`、`materialCount`、`connectedCount`、`speed`
  - `modelHash`、`palette[]`、`blocks[]`
- `attachments[]`：独立 `KinematicContraption` 附件
  - `uuid`（实体 UUID，非实体实现为 `contraption-<hex>`）、`groupId`、`parentId`、
    `kind: "contraption"`、`dimension`
  - 与 body 相同的 `origin/position/originOffset/rotation/scale/velocity/angularVelocity`
    及 `modelHash/palette/blocks`
- `palette[]` 项：`name`、`color`、`opaque`、`props`（该 BlockState 的完整属性键值）
- `blocks[]`：按相对坐标编码的 palette 索引序列

服务端每 10 tick（0.5s）单线程异步原子写出 `live.json`，每 200 tick（10s）重扫方块；
只输出已加载/强加载的 sub-level。`VehicleMarkerUpdater` 每组只给 leader 生成
`<leaderUuid>-info` 感叹号 POI。

## 测试

```bash
node --check web/vehiclemap-3d.js
node tests/vehiclemap_web_test.js
```

mock 测试包含 **103 项断言**，覆盖平滑外推连续性、POI/环远近切换与三视角显示、局部 -Z
前向、角速度外推、连接体分组、玩家列表注入、点击拦截、跟随/平移/Esc/切图、v3 模型清单与
PNG/atlas 加载、variants/multipart、元素旋转、OBJ/composite、Aeronautics propeller
partial、附件单独渲染/显隐/清理等。测试读取 `build/materials/`，首次运行前先生成材质文件；
可通过 `VEHICLEMAP_MATERIALS` 指定其他材质目录。

## 已知限制

- 依赖 BlueMap 5.7 webapp 内部对象和 controls monkey-patch，BlueMap 升级需回归测试。
- 静态方块模型覆盖 blockstate/父模型链/elements、`neoforge:composite`、`neoforge:obj`+MTL
  及 Aeronautics propeller 静态叶片 partial；依赖 Ble/BlockEntityRenderer 的动态模型无法
  烘焙，部分方块（箱子、床、垃圾桶、流体等）回退为 `f` 贴图整方块或 MapColor 白块。
  Create 流体管道只显示静态核心件；无匹配 multipart 状态按原版规则留空。
- 动态 copycat 方块（贴图由方块实体决定）未生成 per-block 模型，回退整方块 MapColor。
- 半透明贴图按 alpha ≥0.5 镂空处理，不做半透明混合排序。
- 客户端 jar/模组更新后需要重新运行 `tools/build_materials.py` 并部署新产物；静态资源
  JSON/PNG 请求使用 `cache: 'no-cache'`，前端 JS 需要更新版本参数以绕过 BlueMap 的 24h 缓存。
- 独立 contraption 附件仅导出挂在合格组所在 plot 上、Sable 已注册的 `KinematicContraption`；
  未装配/不在合格组内或普通 Create 结构不会显示。附件方块仍受上述静态模型限制。服务端按
  tick 采样姿态差分角速度，极高转速（>半圈/tick）存在别名误差。
- 未加载/未强加载的物理结构不会显示。
- 指南针以模型局部 `-Z` 为前向、标签 0° 为世界北（世界 `-Z`）；不遵循该约定的模型会表现为
  指针反向，需要按局部 -Z 约定建模或后续增加逐结构校正。
- `live.json` 与玩家列表图标由 BlueMap 静态托管，无鉴权，权限与地图同级。

## 文件结构

- `src/` — 服务端 Java 源码（模型导出、BlueMap 标记、检测/追踪、命令、配置等）
- `resources/META-INF/` — NeoForge 模组元数据
- `build.sh` — ECJ 编译与打包脚本
- `tools/build_materials.py` — 方块模型/材质生成脚本
- `web/vehiclemap-3d.js` — BlueMap 前端脚本
- `web/vehiclemap-structure.png` — 玩家追踪列表图标
- `tests/vehiclemap_web_test.js` — Node mock 测试
- `docs/` — 预览图

## 致谢与许可

- 原版 **VehicleMap 1.0.0**（authors: VehicleMapTeam，`META-INF/neoforge.mods.toml` 声明
  许可证 MIT）。
- 本项目基于 VehicleMap 1.0.0 改造，同样以 MIT 许可证发布，详见 [LICENSE](LICENSE)。
