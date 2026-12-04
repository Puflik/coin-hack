// Запуск с Node.js, Playwright и Chromium. Проверяет сайт в отдельной временной сети.
const {chromium}=require('playwright');
const {fork}=require('node:child_process');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {createServer}=require('node:net');
(async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pshik-ui-'));
 const socket=createServer().listen(0,'127.0.0.1');await once(socket,'listening');
 const port=socket.address().port;socket.close();await once(socket,'close');
 const base='http://127.0.0.1:'+port+'/';
 const child=fork('scripts/local.mjs',{silent:true,env:{...process.env,PORT:String(port),PSH_LOCAL_DATA:dir}});
 let browser;
 try{
   await new Promise((ok,fail)=>{
     const timer=setTimeout(()=>fail(Error('Сервер не запустился')),60000);
     child.once('exit',code=>{clearTimeout(timer);fail(Error('Код сервера '+code));});
     child.stdout.on('data',data=>{if(data.toString().includes('Пшик: ')){clearTimeout(timer);ok();}});
   });
   browser=await chromium.launch({executablePath:process.env.CHROME_BIN || undefined,headless:true});
   const context=await browser.newContext(), pg=await context.newPage();
   const errors=[];pg.on('pageerror',e=>errors.push(e.message));
   await pg.goto(base+'#/join');
   await pg.fill('#j-login','browser-user');await pg.fill('#j-name','Студент Пшик');
   await pg.fill('#j-pass','demo-password-9411');await pg.fill('#j-pass2','demo-password-9411');await pg.check('#j-ok');
   await pg.evaluate(async()=>{document.activeElement.blur();await PSH.refresh(true);});
   assert.equal(await pg.inputValue('#j-login'),'browser-user');
   await pg.click('[data-form="join"] button[type=submit]');
   const balance=pg.locator('[data-testid="balance"]');
   await balance.waitFor();const amount=await balance.innerText();assert.match(amount,/164/);
   await context.close();
   const fresh=await browser.newContext(), page=await fresh.newPage();
   page.on('pageerror',e=>errors.push(e.message));await page.goto(base+'#/login');
   await page.fill('input[name=login]','browser-user');await page.fill('input[name=password]','demo-password-9411');
   await page.click('#login-form button');await page.waitForSelector('[data-testid="balance"]');
   assert.equal(await page.locator('[data-testid="balance"]').innerText(),amount);
   for(const route of ['events','catalog/nki','catalog','orders','profile','wallet/receive','activity','explorer']){
     await page.goto(base+'#/'+route);
     await page.waitForFunction(()=>window.PSH?.store?.phase==='ready' && !!document.querySelector('#app'));
     if(route==='catalog/nki') {
       await page.waitForSelector('.price-split');
       assert.match(await page.locator('.price-split').innerText(),/300 PSH/);
       assert.equal(await page.locator('a[href^="#/market"]').count(),0);
     }
     assert.doesNotMatch(await page.locator('#app').innerText(),/Экран не открылся/);
   }
   require('node:child_process').execFileSync(process.execPath,['scripts/admin.mjs','grant','browser-user'],{env:{...process.env,PSH_LOCAL_DATA:dir}});
   await page.reload();await page.goto(base+'#/operator');
   try{await page.waitForSelector('a[href="#/operator/council"]',{timeout:5000});}catch{throw Error('Кабинет: '+(await page.locator('#app').innerText()).slice(0,800)+' '+errors.join('; '));}
   const retry=await browser.newPage();
   await retry.goto(base+'#/join');
   await retry.fill('#j-login','browser-user');await retry.fill('#j-name','Второй студент');
   await retry.fill('#j-pass','demo-password-9412');await retry.fill('#j-pass2','demo-password-9412');await retry.check('#j-ok');
   await retry.click('form[data-form="join"] button[type=submit]');
   await retry.waitForSelector('#j-err:visible');
   assert.match(await retry.innerText('#j-err'),/зарегистрирован/);
   assert.equal(await retry.evaluate(()=>localStorage.getItem('pshik-keystore')),null);
   await retry.fill('#j-login','browser-user-two');
   await retry.click('form[data-form="join"] button[type=submit]');
   await retry.waitForSelector('[data-testid="balance"]');
   assert.deepEqual(errors,[]);console.log('Проверены регистрация, вход в другом браузерном профиле, баланс, разделы сайта и кабинет оператора.');
 }finally{if(browser)await browser.close();if(child.exitCode===null){const exited=once(child,'exit');child.send('shutdown');await exited;}
 await fs.rm(dir,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});


