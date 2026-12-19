# 冻结 0.1.23 读取基线（测试专用）

`lib/index.js` 是从本插件 **0.1.23 版**冻结的宿主源码复制来的**只读基线输入**，
仅供 `runtime-split` / `assembly-split` 做旧/新对照；不参与运行时，不是产品代码。

可用 `STICKY_NOTES_BASELINE=/abs/path/to/0.1.23/lib/index.js` 覆盖。
