import { execFileSync } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createGzip } from 'node:zlib';

const project = fileURLToPath(new URL('../', import.meta.url));
const projectDesktop = join(project, 'desktop');
const buildPrefix = '.wish-tree-build-';
const sourceNames = ['Program.cs', 'Launcher.cs', 'ServerProcess.cs'];
const appFiles = ['server.js', 'event-server.js', 'package.json'];
const coreName = 'Microsoft.Web.WebView2.Core.dll';
const formsName = 'Microsoft.Web.WebView2.WinForms.dll';
const loaderName = 'WebView2Loader.dll';
const compiler = join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');

async function requireFile(path) {
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) throw new Error(`Не найден файл для сборки. ${path}`);
}

async function publicFiles() {
  const entries = await readdir(join(project, 'public'), { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const [stem] = entry.name.split('.');
    const supported = /^[A-Za-z0-9._-]+$/.test(entry.name) && !entry.name.endsWith('.') &&
      !/^(?:con|prn|aux|nul|com\d|lpt\d)$/i.test(stem);
    if (!entry.isFile() || !supported) {
      throw new Error(`Оболочка не сможет извлечь этот файл. public/${entry.name}`);
    }
    files.push(`public/${entry.name}`);
  }
  return files.sort();
}

function verifyRuntime(nodeExe) {
  const runtime = JSON.parse(execFileSync(nodeExe, [
    '-p',
    'JSON.stringify({platform:process.platform,arch:process.arch,major:Number(process.versions.node.split(".")[0]),lts:process.release.lts})',
  ], { encoding: 'utf8', windowsHide: true }).trim());
  if (runtime.platform !== 'win32' || runtime.arch !== 'x64' || runtime.major < 22 || !runtime.lts) {
    throw new Error('Для сборки нужен Node.js LTS 22 или новее для Windows x64.');
  }
}

function assemblyVersions(version) {
  const match = typeof version === 'string' &&
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.exec(version);
  if (!match || match.slice(1).some((part) => Number(part) > 65534)) {
    throw new Error('Укажите допустимую версию приложения в package.json.');
  }
  const fileVersion = `${match.slice(1).join('.')}.0`;
  return [
    `[assembly: System.Reflection.AssemblyVersion("${fileVersion}")]`,
    `[assembly: System.Reflection.AssemblyFileVersion("${fileVersion}")]`,
    `[assembly: System.Reflection.AssemblyInformationalVersion("${version}")]`,
    '',
  ].join('\n');
}

async function build() {
  const [nodeArgument, webViewArgument, ...extra] = process.argv.slice(2);
  if (process.platform !== 'win32' || !nodeArgument || !webViewArgument || extra.length) {
    throw new Error('Запустите в Windows команду node scripts/build-portable.mjs <папка Node.js LTS x64> <папка WebView2>.');
  }

  const nodeFolder = resolve(nodeArgument);
  const webView = resolve(webViewArgument);
  const nodeExe = join(nodeFolder, 'node.exe');
  const core = join(webView, 'lib', 'net462', coreName);
  const forms = join(webView, 'lib', 'net462', formsName);
  const loader = join(webView, 'runtimes', 'win-x64', 'native', loaderName);
  const version = JSON.parse(await readFile(join(project, 'package.json'), 'utf8')).version;
  const versionSource = assemblyVersions(version);
  const outputName = `Wish-Tree-v${version}-win-x64.exe`;
  const bundle = [
    ...[...appFiles, ...await publicFiles()].map((path) => [join(project, path), `Bundle/${path}`]),
    [join(nodeFolder, 'LICENSE'), 'Bundle/NODE-LICENSE.txt'],
    [join(webView, 'LICENSE.txt'), 'Bundle/WEBVIEW2-LICENSE.txt'],
    [join(webView, 'NOTICE.txt'), 'Bundle/WEBVIEW2-NOTICE.txt'],
  ];
  const desktopInputs = [
    ...[...sourceNames, 'mark.ico', 'app.manifest'].map((name) => [join(projectDesktop, name), name]),
    [core, coreName],
    [forms, formsName],
    [loader, loaderName],
  ];

  await Promise.all([compiler, nodeExe, ...desktopInputs.map(([source]) => source), ...bundle.map(([source]) => source)]
    .map(requireFile));
  verifyRuntime(nodeExe);

  const distPath = join(project, 'dist');
  await mkdir(distPath, { recursive: true });
  const dist = await realpath(distPath);
  const temporary = await mkdtemp(join(dist, buildPrefix));

  try {
    // Keep compiler paths relative with simple names. This also handles spaces
    // and commas in the supplied Node.js and WebView2 directories.
    for (const [source, name] of desktopInputs) await copyFile(source, join(temporary, name));
    await writeFile(join(temporary, 'Version.cs'), versionSource, 'utf8');

    const resources = [];
    for (const [index, [source, id]] of bundle.entries()) {
      const name = `bundle-${index}.bin`;
      await copyFile(source, join(temporary, name));
      resources.push(`/resource:${name},${id}`);
    }

    await pipeline(createReadStream(nodeExe), createGzip(), createWriteStream(join(temporary, 'node.exe.gz')));
    execFileSync(compiler, [
      '/nologo', '/target:winexe', '/platform:x64', '/langversion:5', '/codepage:65001', '/optimize+', '/utf8output',
      '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll', '/reference:System.Web.Extensions.dll',
      `/reference:${coreName}`, `/reference:${formsName}`, `/out:${outputName}`,
      '/win32manifest:app.manifest', '/win32icon:mark.ico', '/resource:mark.ico,WishTree.Icon',
      '/resource:node.exe.gz,NodeRuntime',
      `/resource:${coreName},${coreName}`, `/resource:${formsName},${formsName}`,
      `/resource:${loaderName},${loaderName}`,
      ...resources, ...sourceNames, 'Version.cs',
    ], { cwd: temporary, stdio: 'inherit', windowsHide: true });

    const output = join(dist, outputName);
    await rename(join(temporary, outputName), output);
    console.log(output);
  } finally {
    const resolved = await realpath(temporary);
    const location = relative(dist, resolved);
    if (dirname(location) === '.' && location.startsWith(buildPrefix)) {
      await rm(resolved, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
    }
  }
}

try {
  await build();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
