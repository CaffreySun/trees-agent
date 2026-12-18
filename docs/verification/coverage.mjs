// Validate the positional crosswalk and optionally export an offline reader to stdout.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const read=p=>readFileSync(new URL(p,import.meta.url),'utf8').replaceAll('\r\n','\n');
const requirements=read('../product/产品需求文档.md');
const source=requirements.split('## 六　首版验收')[1].split('## 后续待办')[0].trim();
const plan=read('../plans/首版验收与实施顺序.md');
const digest=createHash('sha256').update(source).digest('hex');
assert.equal(digest,'bc48e801296bcd6f66a6fe5de32389126ea5e90208fb4281cdb9d8e03533fbf3',
  '验收原文变化，请先按实际内容重核分组与位置。');
const plain=s=>s.replace(/\[([^\]]+)\]\([^)]+\)/gu,'$1').replace(/\*\*|\x60/g,'').trim();
const sections=['6.1 基础 Agent','6.2 用户管理会话树','6.3 Agent 使用会话树'];
const block=(s,h)=>s.split('### '+h+'\n')[1].split(/\n##/)[0].trim();
const all=[];
let subcases=0;
for (const [ix,heading] of sections.entries()) {
  const cases=[];
  let group='';
  for (const line of block(source,heading).split('\n')) {
    if (/^\| (?!场景|---)/.test(line)) {
      const [,scenario,expected]=line.split('|');
      cases.push({scenario:plain(scenario),expected:plain(expected),extra:[]});
    } else if (line.startsWith('**')) group=plain(line);
    else if (line.startsWith('- ')) cases.push({scenario:group,expected:plain(line.slice(2)),extra:[]});
    else if (/^\d+\. /.test(line)) {
      const [,number,scenario,expected]=line.match(/^(\d+)\. \*\*(.+?)\*\*(.*)$/);
      assert.equal(+number,cases.length+1);
      cases.push({scenario:plain(scenario),expected:plain(expected),extra:[]});
    } else if (line.startsWith('    - ')) {
      cases.at(-1).extra.push(plain(line.slice(6))); subcases++;
    }
  }
  assert.equal(cases.length,[15,52,36][ix]);
  for (const line of block(plan,heading).split('\n').filter(l=>/^\| \d/.test(l))) {
    const [,positions,topic,example,remaining]=line.split('|').map(plain);
    assert(topic && example && remaining);
    const tests=[...line.matchAll(/\]\(\.\.\/\.\.\/(test\/[\w/-]+\.test\.ts)\)/g)].map(m=>m[1]);
    assert(tests.length,'缺少测试入口 '+topic);
    for(const test of tests)assert(read('../../'+test).trim(),'测试文件为空 '+test);
    for (const range of positions.split('、')) {
      const [first,last=first]=range.split('–').map(Number);
      assert(first>=1 && last>=first && last<=cases.length,positions);
      for (let i=first;i<=last;i++) {
        const row=cases[i-1];
        assert(!row.topic,'重复 '+heading+' '+i);
        Object.assign(row,{section:heading,position:i,topic,example,remaining,tests});
      }
    }
  }
  for (const row of cases) assert(row.topic && row.scenario && row.expected,'未映射 '+row.scenario);
  all.push(...cases);
}
assert.equal(subcases,43);
if (!process.argv.includes('--html')) {
  console.log('v0.42: 15 + 45 + 7 + 36 = '+all.length+' entries mapped once. Nested bullets: '+subcases+'. Coverage only.');
} else {
  const payload=JSON.stringify(all).replaceAll('<','\\u003c');
  console.log(`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Trees · 首版验收对照</title>
<style>
*{box-sizing:border-box}body{margin:0;color:#1b2e29;background:#f7f9f7;font:15px/1.7 system-ui,"PingFang SC",sans-serif}
main{max-width:1250px;margin:auto;padding:32px 32px 16px}h1,h2,h3,p{margin:0}p{margin-bottom:10px}
header,nav,.split,.bar{display:flex;gap:12px;align-items:center}header,.bar{justify-content:space-between}
h1{font-size:29px;letter-spacing:-1px}h2{font-size:22px;line-height:1.5;margin:9px 0 16px}
h3{font-size:14px;margin:22px 0 6px;color:#21654d}small,header span,#count,footer{font-size:13px;color:#51665d}
nav{margin:16px 0;flex-wrap:wrap;gap:8px}button,input{font:inherit;color:inherit;line-height:1.5}
button{cursor:pointer;border:0;border-radius:8px;background:none;padding:7px 11px}
button:hover{background:#ecf3ee}button[aria-pressed=true]{background:#155d46;color:white}
input{border-radius:8px;border:1px solid #c5d4cb;padding:10px 13px;flex:1;min-width:175px}
.split{align-items:stretch;gap:0;background:white;border:1px solid #dce5df;border-radius:14px;overflow:hidden;height:calc(100dvh - 240px);min-height:420px}
#list,article{overflow:auto;overscroll-behavior:contain}
#list{width:39%;border-right:1px solid #dce5df;padding:7px}
#list button{display:block;text-align:left;width:100%;padding:13px 14px;line-height:1.6}
#list button span{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
#list button[aria-current=true]{background:#e7f3eb;color:#154634}
article{flex:1;padding:26px 32px}button:focus-visible,input:focus-visible{outline:3px solid #238361;outline-offset:-2px}
aside{border-radius:11px;background:#f0f6f2;padding:17px 20px;margin:16px 0}
aside h3{margin-top:0}ol{padding-left:23px}li{padding:4px 0}
footer{padding-top:10px}#reset{font-size:14px}
@media(max-width:800px){main{padding:16px 12px}h1{font-size:23px}header,nav{flex-wrap:wrap;gap:5px}nav button{font-size:14px;padding:6px 8px}input{flex-basis:100%}.split{display:block;height:auto}#list{width:auto;max-height:29vh;border-right:0;border-bottom:1px solid #dce5df}article{padding:17px}article h2{font-size:19px}.bar{flex-wrap:wrap}}
</style></head><body>
<main><header><h1>Trees　首版验收对照</h1><span>需求 v0.42 · 待正式验收</span></header>
<small>${all.length} 个主条目，另含 ${subcases} 个子项。可搜索正式测试路径。每个入口仅核对组内的部分条件。</small>
<nav aria-label="按需求章节查看" id="nav"><input id="query" type="search" placeholder="查找原文、场景或证据" aria-label="查找原文、场景或证据"><button id="reset">清空</button></nav>
<div class="split"><div id="list" role="region" aria-label="条目列表"></div><article id="detail" aria-live="polite"></article></div>
<footer class="bar"><span id="count"></span><span>按需求原序定位。用户表第 46 至 52 项为表后组合场景。</span></footer></main>
<script>
const rows=${payload};
const by=id=>document.getElementById(id);
const tabs=['全部',...new Set(rows.map(r=>r.section))];
let section='全部',current=null;
function add(root,tag,text) {
 const el=document.createElement(tag);
 if(text)el.textContent=text;
 root.append(el);
 return el;
}
function select(row,button) {
 current=row;
 by('list').querySelector('[aria-current=true]')?.removeAttribute('aria-current');
 button.setAttribute('aria-current','true');
 const area=by('detail');area.replaceChildren();
 add(area,'small',row.section+'　/　第 '+row.position+' 项　·　'+row.topic);
 add(area,'h2',row.scenario);
 add(area,'p',row.expected);
 if(row.extra.length){
   add(area,'h3','同时核对的子项');
   const list=add(area,'ol');
   for(const item of row.extra)add(list,'li',item);
 }
 const box=add(area,'aside');
 add(box,'h3','整组验收条件');
 add(box,'div',row.remaining);
 add(area,'h3','同组的正式测试');
 add(area,'p',row.example);
 const tests=add(area,'ul');
 for(const path of row.tests)add(tests,'li',path);
 add(area,'small','路径相对于仓库根目录。实际测试条件和结果见 docs/verification/首版实测.md。');
 area.scrollTop=0;
}
function refresh(){
 const words=by('query').value.trim().toLowerCase().split(/\\s+/);
 const filtered=rows.filter(r=>(section==='全部'||section===r.section)&&words.every(w=>Object.values(r).join(' ').toLowerCase().includes(w)));
 for(const b of by('nav').querySelectorAll('button[data-filter]'))b.setAttribute('aria-pressed',String(b.textContent===section));
 by('count').textContent='显示 '+filtered.length+' / '+rows.length+' 项';
 const list=by('list');list.replaceChildren();
 if(!filtered.length){by('detail').textContent='没有匹配的条目。可以删减关键词或切换到全部章节。';return;}
 const chosen=filtered.includes(current)?current:filtered[0];
 for(const row of filtered){
   const b=add(list,'button');add(b,'small',row.section.slice(0,3)+' · '+row.position+'　'+row.topic);
   add(b,'span',row.scenario+(row.scenario.endsWith('组合场景')?'　'+row.expected:''));
   b.onclick=()=>select(row,b);
   if(row===chosen)select(row,b);
 }
 const selected=list.querySelector('[aria-current=true]');
 list.scrollTop=selected.getBoundingClientRect().top-list.getBoundingClientRect().top+list.scrollTop-7;
}
for(const tab of tabs){
 const b=document.createElement('button');b.textContent=tab;b.dataset.filter='yes';
 b.onclick=()=>{section=tab;current=null;refresh();};
 by('nav').insertBefore(b,by('query'));
}
by('query').oninput=refresh;
by('reset').onclick=()=>{by('query').value='';section='全部';current=null;refresh();};
refresh();
</script></body></html>`);
}
