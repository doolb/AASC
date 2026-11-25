// 从已知变体提交前的 Git 版本读取原版，并把首次动物/机关说明写入各套关卡 JSON。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { levelSubjects, SUBJECTS } from '../web/pig-level/level-data.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const relative = 'subproject/aasc-game/web/pig-level';
const web = path.join(root, relative);
const files = fs.readdirSync(web).filter(name => /^level-\d+\.json$/.test(name)).sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
fs.mkdirSync(path.join(web, 'original'), { recursive: true });
for (const campaign of ['variant', 'original']) {
    const seen = new Set();
    for (const file of files) {
        const source = campaign === 'original'
            ? execFileSync('git', ['show', `08189fa9^:${relative}/${file}`], { cwd: root, maxBuffer: 4 * 1024 * 1024 }).toString()
            : fs.readFileSync(path.join(web, file), 'utf8');
        const data = JSON.parse(source);
        data.intro = [];
        if (data.id === 2) data.intro.push({ key: 'difficulty-2', title: '难度提升！', text: '从这一关开始，地图更大，阻挡也更多。先找出口，再逐步腾出通道；遇到困难可以撤回或查看步骤提示。', subject: 'difficulty', once: true });
        for (const subject of levelSubjects(data)) {
            if (seen.has(subject)) continue;
            seen.add(subject);
            data.intro.push({ key: `meet-${subject}`, title: `认识${SUBJECTS[subject][1]}`, text: SUBJECTS[subject][2], subject, once: true });
        }
        const formatSource = campaign === 'original' ? source : execFileSync('git', ['show', `08189fa9:${relative}/${file}`], { cwd: root, maxBuffer: 4 * 1024 * 1024 }).toString();
        const spacing = formatSource.trim().includes('\n') ? 2 : undefined;
        fs.writeFileSync(path.join(web, campaign === 'original' ? 'original' : '', file), `${JSON.stringify(data, null, spacing)}\n`);
    }
}
console.log(`两套各 ${files.length} 关及 JSON 开场介绍已准备完成`);
