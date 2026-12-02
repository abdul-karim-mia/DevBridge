/** Browser smoke tests for the standalone website; uses only the installed Chromium. */
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);
const pages = [
  'index.html',
  'features.html',
  'tools.html',
  'guide.html',
  'security.html',
  'download.html',
];

async function main() {
  const browser = process.argv[2];
  if (!browser) throw Error('Usage: node tests/run-web.cjs <Chrome/Chromium executable>');
  const site = path.resolve(__dirname, '../web');
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'devbridge-web-'));
  try {
    await fs.cp(site, temp, { recursive: true });
    for (const page of pages) {
      const file = path.join(temp, page);
      const source = await fs.readFile(file, 'utf8');
      // Validate local file targets before launching the browser. External links are not fetched.
      for (const match of source.matchAll(/(?:href|src)="([^"]+)"/g)) {
        const url = match[1];
        if (!url.startsWith('#') && !/^[a-z]+:/i.test(url))
          await fs.access(path.resolve(temp, url.split('#')[0]));
      }
      const probe = `<script>addEventListener('load',()=>{try{
        const assert=(v,m)=>{if(!v)throw Error(m)};
        assert(document.querySelectorAll('h1').length===1,'one page title');
        assert(document.querySelectorAll('nav a[aria-current="page"]').length===1,'active navigation');
        assert(document.querySelectorAll('#navigation a').length===6,'all pages linked');
        assert([...document.images].every(i=>i.complete&&i.naturalWidth>0),'missing SVG');
        assert(document.documentElement.scrollWidth<=document.documentElement.clientWidth+1,'horizontal overflow '+document.documentElement.scrollWidth+'/'+document.documentElement.clientWidth);
        const before=document.documentElement.dataset.theme;
        document.querySelector('.theme-toggle').click();
        assert(document.documentElement.dataset.theme!==before,'theme switch');assert(document.documentElement.scrollWidth<=document.documentElement.clientWidth+1,'overflow after theme switch');
        document.querySelector('.theme-toggle').click();
        if(innerWidth<=860){const m=document.querySelector('.menu-toggle');m.click();assert(m.getAttribute('aria-expanded')==='true','mobile menu open');document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));assert(m.getAttribute('aria-expanded')==='false','mobile menu close');}
        const tabs=[...document.querySelectorAll('[data-demo-tab]')];
        if(tabs.length){for(const b of tabs){b.click();assert(b.getAttribute('aria-pressed')==='true','demo selection');assert(document.querySelector('[data-demo-panel="'+b.dataset.demoTab+'"]').hidden===false,'demo panel');}}
        const walks=[...document.querySelectorAll('[data-walkthrough]')];
        if(walks.length){
          assert(walks.length===4,'four client walkthroughs');
          assert(getComputedStyle(document.querySelector('.client-jump')).display!=='none','client jump navigation visible');
          for(const frame of walks){
            const row=frame.closest('.client-walkthrough'),steps=[...row.querySelectorAll('[data-walk-select]')],prev=frame.querySelector('[data-walk-prev]'),next=frame.querySelector('[data-walk-next]'),play=frame.querySelector('[data-walk-play]');
            assert(steps.length===4&&prev.disabled,'initial walkthrough state');
            if(innerWidth<=860)assert(row.querySelector('.walk-copy-text').getBoundingClientRect().bottom<=frame.getBoundingClientRect().top,'mobile stacking');
            for(let i=0;i<4;i++){steps[i].click();assert(frame.dataset.step===String(i)&&steps[i].getAttribute('aria-pressed')==='true','step selection');}
            assert(next.disabled,'last step boundary');prev.click();assert(frame.dataset.step==='2','previous step');next.click();assert(frame.dataset.step==='3','next step');
            if(!play.disabled){play.click();assert(frame.dataset.step==='0'&&play.getAttribute('aria-pressed')==='true','replay');play.click();assert(play.getAttribute('aria-pressed')==='false','pause');}
            steps[0].click();
          }
          assert(document.documentElement.scrollWidth<=document.documentElement.clientWidth+1,'walkthrough overflow');
        }
        const search=document.querySelector('#tool-search');
        if(search){search.value='file.read';search.dispatchEvent(new Event('input'));assert(document.querySelectorAll('[data-tool]:not([hidden])').length===1,'tool filter');search.value='impossible-match';search.dispatchEvent(new Event('input'));assert(!document.querySelector('#tool-empty').hidden,'empty filter');search.value='';search.dispatchEvent(new Event('input'));assert(document.querySelectorAll('[data-tool]:not([hidden])').length===9,'restore tools');}
        const detail=document.querySelector('details');if(detail){detail.querySelector('summary').click();assert(detail.open,'FAQ expands');}
        parent.postMessage({page:location.pathname.split('/').pop(),pass:true,width:innerWidth},'*');
      }catch(e){parent.postMessage({page:location.pathname.split('/').pop(),pass:false,error:e.message,width:innerWidth},'*');}});</script>`;
      await fs.writeFile(file, source.replace('</body>', probe + '</body>'));
    }
    for (const width of [320, 360, 480, 768, 1024, 1440, 1920]) {
      const wrapper = path.join(temp, 'fixture.html');
      const html =
        '<!doctype html><html><body><script>const results=new Map();addEventListener("message",e=>{const d=e.data;if(!d||!d.page)return;results.set(d.page,d);if(results.size===6){const n=document.createElement("pre");n.id=[...results.values()].every(x=>x.pass&&x.width===' +
        width +
        ')? "web-pass":"web-fail";n.textContent=JSON.stringify([...results.values()]);document.body.append(n)}});</script>' +
        pages
          .map(
            (p) =>
              '<iframe title="' +
              p +
              '" src="' +
              p +
              '" width="' +
              width +
              '" height="920" style="border:0;display:block"></iframe>',
          )
          .join('') +
        '</body></html>';
      await fs.writeFile(wrapper, html);
      const { stdout } = await exec(
        browser,
        [
          '--headless',
          '--disable-gpu',
          '--no-sandbox',
          '--disable-dev-shm-usage',
          '--allow-file-access-from-files',
          '--disable-background-networking',
          '--user-data-dir=' + path.join(temp, 'profile-' + width),
          '--virtual-time-budget=9000',
          '--dump-dom',
          pathToFileURL(wrapper).href,
        ],
        { timeout: 45000, maxBuffer: 2 * 1024 * 1024 },
      );
      if (!stdout.includes('id="web-pass"'))
        throw Error(width + 'px failed: ' + stdout.slice(-2600));
      console.log('All six pages passed at ' + width + 'px');
    }
  } finally {
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
