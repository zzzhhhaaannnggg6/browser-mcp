import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { openContext } from './feishu.js';

const DOMAIN = process.env.FEISHU_DOMAIN || 'feishu.cn';

const context = await openContext({ headless: false });
const page = await context.newPage();
await page.goto(`https://www.${DOMAIN}/`);

console.log('');
console.log('  浏览器已打开,请在窗口里完成飞书登录。');
console.log('  登录成功后,回到这里按 Enter 保存会话。');
console.log('');

const rl = readline.createInterface({ input, output });
await rl.question('按 Enter 继续... ');
rl.close();

await context.close();
console.log('登录态已保存到 data/auth/');
