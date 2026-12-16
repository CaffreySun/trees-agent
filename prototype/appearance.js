'use strict';

// Apply persisted preferences before styles load. The design sheet uses an isolated preview.
const TreesAppearance = (() => {
  const key = 'trees.appearance.v1';
  const sheet = document.documentElement.hasAttribute('data-design-sheet');
  const defaults = {theme:'system', bodyFont:'system', bodySize:15, codeFont:'system', codeSize:14};
  const themes = {light:'浅色', dark:'深色', system:'跟随系统'};
  const faces = {
    system: ['系统默认','var(--font)'],
    sans: ['无衬线','Arial, "PingFang SC", "Microsoft YaHei", sans-serif'],
    serif: ['衬线','Georgia, "Songti SC", "Noto Serif CJK SC", SimSun, serif']
  };
  const candidates = ['Menlo','Monaco','SF Mono','Consolas','Cascadia Mono','Courier New',
    'JetBrains Mono','Fira Code','Source Code Pro','DejaVu Sans Mono','Liberation Mono'];
  const media = matchMedia('(prefers-color-scheme: dark)');
  const root = document.documentElement;
  let fonts;
  function codeFonts() {
    if (fonts) return fonts;
    const ctx = document.createElement('canvas').getContext('2d');
    // Match only usable local families. Missing fonts would render as different fallbacks.
    const width = (family, fallback, text) => {
      ctx.font = '32px "' + family + '", ' + fallback;
      return ctx.measureText(text).width;
    };
    fonts = candidates.filter(family =>
      width(family,'serif','Trees123') === width(family,'sans-serif','Trees123') &&
      width(family,'serif','iiii') === width(family,'serif','WWWW'));
    return fonts;
  }
  function read() {
    let raw;
    try { raw = !sheet && JSON.parse(localStorage.getItem(key)); } catch {}
    const result = {...defaults};
    if (!raw) return result;
    if (Object.hasOwn(themes,raw.theme)) result.theme = raw.theme;
    if (Object.hasOwn(faces,raw.bodyFont)) result.bodyFont = raw.bodyFont;
    if (candidates.includes(raw.codeFont) && codeFonts().includes(raw.codeFont)) result.codeFont = raw.codeFont;
    for (const field of ['bodySize','codeSize']) {
      if (Number.isInteger(raw[field]) && raw[field]>=12 && raw[field]<=22) result[field] = raw[field];
    }
    return result;
  }
  let value = read();
  function apply() {
    const mode = value.theme === 'system' ? (media.matches ? 'dark' : 'light') : value.theme;
    window.dispatchEvent(new Event('trees-before-appearance'));
    root.dataset.theme = mode;
    root.style.setProperty('--copy-font',faces[value.bodyFont][1]);
    root.style.setProperty('--copy',value.bodySize+'px');
    root.style.setProperty('--code-font',value.codeFont === 'system' ? 'var(--mono)' : '"'+value.codeFont+'", var(--mono)');
    root.style.setProperty('--code-size',value.codeSize+'px');
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = mode === 'dark' ? '#191c21' : '#ffffff';
    const panel = document.querySelector('[data-appearance]');
    if (panel) {
      panel.querySelector('input[value="'+value.theme+'"]').checked = true;
      for (const control of panel.querySelectorAll('select')) control.value = value[control.name];
      for (const button of panel.querySelectorAll('[data-step]')) {
        const n = value[button.dataset.field] + Number(button.dataset.step);
        button.disabled = n<12 || n>22;
      }
      panel.querySelector('[data-restore]').disabled = Object.keys(defaults).every(k=>value[k]===defaults[k]);
    }
    window.dispatchEvent(new Event('trees-appearance'));
  }
  function update(next) {
    value = next;
    if (!sheet) {
      try { localStorage.setItem(key,JSON.stringify(value)); }
      catch { document.querySelector('[data-appearance-error]').hidden = false; }
    }
    apply();
  }
  function fontRow(id,label,options) {
    const size = id+'Size';
    const step = (n,action,symbol) => '<button type="button" data-step="'+n+'" data-field="'+size+
      '" aria-label="'+action+label+'字号">'+I(symbol)+'</button>';
    return '<div class="font-row"><label for="'+id+'Font">'+label+'</label>'+
      '<select id="'+id+'Font" name="'+id+'Font" aria-label="'+label+'字体">'+
      options.map(([k,name])=>'<option value="'+k+'">'+name+'</option>').join('')+'</select>'+
      '<div class="size-stepper">'+step(-1,'减小','minus')+
      '<select name="'+size+'" aria-label="'+label+'字号">'+
      Array.from({length:11},(_,i)=>'<option value="'+(i+12)+'">'+(i+12)+' px</option>').join('')+
      '</select>'+step(1,'增大','plus')+'</div></div>';
  }
  function mount(panel) {
    panel.setAttribute('data-appearance','');
    const minis = '<span class="mini-window"><i></i><b></b><em></em></span>';
    panel.innerHTML = '<div class="appearance-head"><h3>外观</h3>'+
      '<button type="button" class="restore-style" data-restore>'+I('history')+'恢复默认</button></div>'+
      '<fieldset class="theme-options"><legend>主题</legend><div>'+
      Object.entries(themes).map(([mode,title])=>'<label class="theme-card '+mode+'">'+
        '<input type="radio" name="theme" value="'+mode+'"><span class="mini" aria-hidden="true">'+
        minis+(mode==='system'?minis:'')+'</span><span class="card-label">'+title+'</span></label>').join('')+
      '</div></fieldset><div class="font-rows">'+
      fontRow('body','正文',Object.entries(faces).map(([k,v])=>[k,v[0]]))+
      fontRow('code','代码',[['system','系统等宽字体'],...codeFonts().map(name=>[name,name])])+
      '</div><div class="appearance-preview"><span>实时预览</span>'+
      '<p>Atlas Web 有 3 条分支。</p><code>count = 3</code></div>'+
      '<small role="status" data-appearance-error hidden>浏览器无法保存外观设置，当前页面仍可使用。</small>';
    panel.onchange = ({target}) => {
      const name = target.name;
      if (!Object.hasOwn(defaults,name)) return;
      update({...value, [name]:name.endsWith('Size') ? Number(target.value) : target.value});
    };
    panel.onclick = ({target}) => {
      const button = target.closest('button');
      if (!button) return;
      if (button.hasAttribute('data-restore')) update({...defaults});
      else if (button.dataset.step) {
        const {field,step} = button.dataset;
        update({...value,[field]:value[field]+Number(step)});
      }
    };
    apply();
  }
  media.addEventListener('change',()=>{ if (value.theme==='system') apply(); });
  if (!sheet) window.addEventListener('storage',event=>{
    if (event.key===key || event.key===null) { value=read(); apply(); }
  });
  apply();
  return {mount};
})();
