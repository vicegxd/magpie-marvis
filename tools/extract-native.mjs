// 从本机已安装的 Marvis Windows 客户端提取 Beacon SDK 的 4 个文件到插件 native/。
// 用法：
//   node tools/extract-native.mjs                      # 自动查找
//   node tools/extract-native.mjs "F:\sofaware\marvis" # 手动指定安装目录
//   node tools/extract-native.mjs --check              # 复制后立刻试签一张 uskey
//
// 自动查找顺序：
//   1. 命令行参数（安装根目录 / Marvis 目录 / Application 目录 / win32-native 目录都行）
//   2. 浏览器扩展的 native messaging 配置 %LOCALAPPDATA%\Marvis\nmh\*.json 里记录的真实路径
//      （Marvis 允许装到任意目录，这条路最可靠）
//   3. %ProgramFiles%\Tencent\Marvis\Application\<version>\win32-native
//   4. C: ~ H: 盘的 Program Files 下同样的路径
//
// 只复制，不改客户端。复制前请确认你使用本插件的方式符合腾讯的服务条款。

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const NATIVE = join(ROOT, "native")
const FILES = ["beacon_napi.node", "qimei.dll", "beacon_sdk.dll", "beacon_wrapper.dll"]

const args = process.argv.slice(2)
const checkOnly = args.includes("--check")
const manual = args.filter((a) => !a.startsWith("--"))

/** 在某个 Application 目录下收集所有含 beacon_napi.node 的 win32-native 目录 */
function addApplicationDir(appDir, out) {
  if (!appDir || !existsSync(appDir)) return
  let versions = []
  try {
    versions = readdirSync(appDir).sort().reverse()
  } catch {
    return
  }
  for (const ver of versions) {
    const dir = join(appDir, ver, "win32-native")
    if (existsSync(join(dir, "beacon_napi.node")) && !out.includes(dir)) out.push(dir)
  }
}

/** 从一个路径出发，把它当成 win32-native / Application / Marvis / 安装根都试一遍 */
function addAnyPath(input, out) {
  const p = resolve(String(input))
  if (existsSync(join(p, "beacon_napi.node")) && !out.includes(p)) {
    out.push(p)
    return
  }
  addApplicationDir(p, out)
  addApplicationDir(join(p, "Application"), out)
  addApplicationDir(join(p, "Marvis", "Application"), out)
  // 从该路径逐层向上找兄弟 Application 目录（例如 ...\MarvisAgent\1.60.x\resource\xxx.exe）
  let dir = p
  for (let i = 0; i < 8 && dirname(dir) !== dir; i++) {
    addApplicationDir(join(dir, "Application"), out)
    addApplicationDir(join(dir, "..", "Marvis", "Application"), out)
    dir = dirname(dir)
  }
}

/** 读浏览器扩展的 native messaging 配置，拿到 marvis-browser-host.exe 的真实位置 */
function fromNativeMessagingHosts(out) {
  const bases = [process.env.LOCALAPPDATA, process.env.APPDATA].filter(Boolean)
  for (const base of bases) {
    const nmh = join(String(base), "Marvis", "nmh")
    if (!existsSync(nmh)) continue
    let files = []
    try {
      files = readdirSync(nmh).filter((f) => f.endsWith(".json"))
    } catch {
      continue
    }
    for (const f of files) {
      try {
        const json = JSON.parse(readFileSync(join(nmh, f), "utf8"))
        const exe = String(json?.path || "")
        if (exe) addAnyPath(exe, out)
      } catch {
        /* 单个配置坏了不影响其它 */
      }
    }
  }
}

/** 常见安装位置 */
function fromProgramFiles(out) {
  const bases = []
  for (const env of ["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"]) {
    if (process.env[env]) bases.push(process.env[env])
  }
  for (const drive of ["C", "D", "E", "F", "G", "H"]) {
    bases.push(`${drive}:\\Program Files`, `${drive}:\\Program Files (x86)`)
  }
  for (const base of bases) addApplicationDir(join(base, "Tencent", "Marvis", "Application"), out)
}

function candidates() {
  const out = []
  for (const p of manual) addAnyPath(p, out)
  fromNativeMessagingHosts(out)
  fromProgramFiles(out)
  return out
}

async function runCheck() {
  const fp = await import("../src/marvis/fingerprint.mjs")
  const status = fp.fingerprintStatus()
  console.log(`\n指纹状态：${JSON.stringify(status, null, 2)}`)
  if (!status.native) {
    console.error(`\n✗ Beacon SDK 未加载成功${status.error ? `：${status.error}` : ""}`)
    process.exit(1)
  }
  const ticket = await fp.uskeyOf({ guid: "check-guid" }, { busInfo: "check" })
  console.log(`\n试签 uskey：${ticket.slice(0, 24)}…（长度 ${ticket.length}）`)
  if (!ticket || ticket === fp.localUskey()) {
    console.error("✗ 出票结果为空或像随机值")
    process.exit(1)
  }
  console.log("✓ 已能用 Beacon SDK 现签 uskey")
}

if (!checkOnly) {
  const dirs = candidates()
  if (dirs.length === 0) {
    console.error("没有找到 Marvis 的 win32-native 目录。")
    console.error('请手动指定安装目录，例如：node tools/extract-native.mjs "F:\\sofaware\\marvis"')
    console.error("或把 beacon_napi.node / qimei.dll / beacon_sdk.dll / beacon_wrapper.dll 手工放进 native/。")
    process.exit(1)
  }

  mkdirSync(NATIVE, { recursive: true })
  const src = dirs[0]
  if (dirs.length > 1) {
    console.log(`找到 ${dirs.length} 个候选目录，使用最新版本：${src}`)
    for (const d of dirs.slice(1)) console.log(`  忽略：${d}`)
  }
  for (const file of FILES) {
    const from = join(src, file)
    if (!existsSync(from)) {
      console.error(`缺少 ${file}（目录 ${src}）`)
      process.exit(1)
    }
    copyFileSync(from, join(NATIVE, file))
    console.log(`copied ${file}`)
  }
  console.log(`完成：${NATIVE}`)
  console.log("可选：把真实 qimei36 写进 native/qimei36.txt，或设置 MARVIS_QIMEI36。")
}

if (checkOnly || args.includes("--check")) await runCheck()
