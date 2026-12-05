import { defineConfig } from 'astro/config';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// solar 使用 build.format: 'file'，而 /toolbox/ 按冻结口径必须暴露尾斜杠目录 URL。
// 构建结束后只归位 dist/toolbox.html 与 dist/toolbox/<slug>.html，不改既有页面输出。
const toolboxDirectoryUrls = {
  name: 'toolbox-directory-urls',
  hooks: {
    'astro:build:done': async ({ dir, logger }) => {
      const root = fileURLToPath(dir);
      const toolboxDir = join(root, 'toolbox');
      const hubSource = join(root, 'toolbox.html');
      if (!existsSync(hubSource)) return;

      await mkdir(toolboxDir, { recursive: true });
      const hubTarget = join(toolboxDir, 'index.html');
      await rm(hubTarget, { force: true });
      await rename(hubSource, hubTarget);

      const names = (await readdir(toolboxDir)).filter(
        (name) => name.endsWith('.html') && name !== 'index.html',
      );
      for (const name of names) {
        const slug = name.slice(0, -'.html'.length);
        const slugDir = join(toolboxDir, slug);
        await mkdir(slugDir, { recursive: true });
        const slugTarget = join(slugDir, 'index.html');
        await rm(slugTarget, { force: true });
        await rename(join(toolboxDir, name), slugTarget);
      }

      logger.info('toolbox: emitted trailing-slash directory URLs under /toolbox/');
    },
  },
};

export default defineConfig({
  output: 'static',
  site: 'https://solarpmlab.com',
  build: { format: 'file' },
  integrations: [toolboxDirectoryUrls],
});
