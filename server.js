const express=require('express'), http=require('http'), {Server}=require('socket.io'), fs=require('fs'), path=require('path'), crypto=require('crypto'), multer=require('multer');
const app=express(), server=http.createServer(app), io=new Server(server);
const dir=process.env.DATA_DIR?path.resolve(process.env.DATA_DIR):path.join(__dirname,'data');
const uploadsDir=path.join(dir,'uploads');fs.mkdirSync(uploadsDir,{recursive:true});
const key=process.env.HOST_KEY||crypto.randomBytes(12).toString('hex'), room=(process.env.ROOM_CODE||'MAKARA').toUpperCase();
const GH_TOKEN=process.env.GITHUB_TOKEN||'', GH_REPO=process.env.GITHUB_REPO||'', GH_BRANCH=process.env.GITHUB_BRANCH||'main';
const GH_QUESTIONS_PATH=(process.env.GITHUB_QUESTIONS_PATH||'data/questions.json').replace(/^\/+/,''), GH_MEDIA_PATH=(process.env.GITHUB_MEDIA_PATH||'data/media').replace(/^\/+|\/+$/g,'');
const githubEnabled=!!(GH_TOKEN&&/^[^/]+\/[^/]+$/.test(GH_REPO));
let state={},githubSaveTimer=null,githubSaveChain=Promise.resolve();
const isQuestionPath=p=>p.startsWith('pages/')||p.startsWith('ans/');
function list(path,filter){return Object.entries(state).filter(([p,d])=>p.split('/')[0]===path&&(!filter||d[filter.field]===filter.value))}
function notify(){for(const socket of io.sockets.sockets.values()){for(const p of socket.docs||[])socket.emit('doc',{path:p,data:state[p]??null});for(const x of socket.cols||[])socket.emit('collection',{...x,items:list(x.path,x.filter)});}}
function ghUrl(filePath){return `https://api.github.com/repos/${GH_REPO}/contents/${filePath.split('/').map(encodeURIComponent).join('/')}`}
async function ghRequest(url,options={}){
 const r=await fetch(url,{...options,headers:{'Accept':'application/vnd.github+json','Authorization':`Bearer ${GH_TOKEN}`,'X-GitHub-Api-Version':'2022-11-28','User-Agent':'Makara-Quiz',...(options.headers||{})}});
 const body=await r.json().catch(()=>({}));
 if(!r.ok){const e=new Error(body.message||`GitHub API hatası (${r.status})`);e.status=r.status;throw e;}
 return body;
}
async function ghRead(filePath){
 try{const item=await ghRequest(`${ghUrl(filePath)}?ref=${encodeURIComponent(GH_BRANCH)}`);if(item.type!=='file')throw Error('GitHub yolu dosya değil: '+filePath);let buffer;if(item.content){buffer=Buffer.from(String(item.content).replace(/\n/g,''),'base64');}else if(item.download_url){const raw=await fetch(item.download_url,{headers:{'Authorization':`Bearer ${GH_TOKEN}`,'User-Agent':'Makara-Quiz'}});if(!raw.ok)throw Error(`GitHub medya indirme hatası (${raw.status})`);buffer=Buffer.from(await raw.arrayBuffer());}else buffer=Buffer.alloc(0);return {buffer,sha:item.sha};}
 catch(e){if(e.status===404)return null;throw e;}
}
async function ghWrite(filePath,buffer,message){
 const old=await ghRead(filePath);
 const body={message,content:buffer.toString('base64'),branch:GH_BRANCH};if(old)body.sha=old.sha;
 await ghRequest(ghUrl(filePath),{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
}
function questionsSnapshot(){const pages={},answers={};for(const [p,d] of Object.entries(state)){if(p.startsWith('pages/'))pages[p.slice(6)]=d;else if(p.startsWith('ans/'))answers[p.slice(4)]=d;}return {version:1,updatedAt:new Date().toISOString(),pages,answers};}
async function loadQuestions(){
 if(!githubEnabled){console.warn('GitHub kayıt sistemi kapalı: GITHUB_TOKEN ve GITHUB_REPO ayarlayın. Sorular yalnızca sunucu belleğinde kalır.');return;}
 const file=await ghRead(GH_QUESTIONS_PATH);if(!file){const legacyPath=path.join(dir,'state.json');if(fs.existsSync(legacyPath)){try{const old=JSON.parse(fs.readFileSync(legacyPath,'utf8'));for(const [p,v] of Object.entries(old)){if(isQuestionPath(p))state[p]=v;}if(Object.keys(state).some(isQuestionPath)){await flushQuestions();console.log('Eski state.json içindeki soru sayfaları GitHub’a taşındı.');return;}}catch(e){console.warn('Eski state.json taşınamadı:',e.message);}}console.log(`GitHub soru dosyası henüz yok; ilk kayıtla oluşturulacak: ${GH_REPO}/${GH_QUESTIONS_PATH}`);return;}
 let data;try{data=JSON.parse(file.buffer.toString('utf8'));}catch(e){throw Error('GitHub questions.json geçerli JSON değil: '+e.message);}
 for(const [id,value] of Object.entries(data.pages||{}))state['pages/'+id]=value;
 for(const [id,value] of Object.entries(data.answers||{}))state['ans/'+id]=value;
 console.log(`GitHub'dan ${Object.keys(data.pages||{}).length} sayfa ve ${Object.keys(data.answers||{}).length} cevap yüklendi.`);
}
async function flushQuestions(){
 if(!githubEnabled)return;
 const payload=Buffer.from(JSON.stringify(questionsSnapshot(),null,2),'utf8');
 await ghWrite(GH_QUESTIONS_PATH,payload,'Makara Quiz soru havuzunu güncelle');
 console.log('Soru havuzu GitHub\'a kaydedildi.');
}
function scheduleQuestionsSave(){
 if(!githubEnabled)return;
 if(githubSaveTimer)clearTimeout(githubSaveTimer);
 githubSaveTimer=setTimeout(()=>{githubSaveTimer=null;githubSaveChain=githubSaveChain.then(flushQuestions).catch(e=>{console.error('GitHub soru kaydı başarısız:',e.message);io.emit('storage-error',{message:e.message});});},900);
}
app.use(express.static(path.join(__dirname,'public')));
const upload=multer({dest:uploadsDir,limits:{fileSize:30*1024*1024}});
app.get('/media/:name',async(req,res)=>{
 const name=path.basename(req.params.name);const local=path.join(uploadsDir,name);
 if(fs.existsSync(local))return res.sendFile(local);
 if(!githubEnabled)return res.status(404).end();
 try{const remote=await ghRead(`${GH_MEDIA_PATH}/${name}`);if(!remote)return res.status(404).end();fs.writeFileSync(local,remote.buffer);res.type(name);res.send(remote.buffer);}
 catch(e){console.error('Medya okunamadı:',e.message);res.status(502).json({error:'Medya GitHub’dan alınamadı'});}
});
app.post('/upload',(req,res,next)=>{if(req.query.key!==key)return res.status(403).json({error:'Yetkisiz'});next()},upload.single('file'),async(req,res)=>{
 if(!req.file)return res.status(400).json({error:'Dosya yok'});
 if(!/^(image|video|audio)\//.test(req.file.mimetype)){fs.unlinkSync(req.file.path);return res.status(400).json({error:'Geçersiz dosya'});}
 const ext=path.extname(req.file.originalname).replace(/[^.a-zA-Z0-9]/g,'');const name=path.basename(req.file.path)+ext;const target=path.join(uploadsDir,name);fs.renameSync(req.file.path,target);
 try{if(githubEnabled&&/^(image|video)\//.test(req.file.mimetype))await ghWrite(`${GH_MEDIA_PATH}/${name}`,fs.readFileSync(target),'Makara Quiz soru medyası ekle');res.json({url:'/media/'+name});}
 catch(e){console.error('Medya GitHub’a kaydedilemedi:',e.message);res.status(502).json({error:'Dosya alındı ancak GitHub’a kaydedilemedi: '+e.message});}
});
io.use((socket,next)=>{const a=socket.handshake.auth||{};const suppliedRoom=String(a.room||'').toUpperCase();const suppliedKey=String(a.key||'');if(!a.uid||(!suppliedKey&&suppliedRoom!==room)||(suppliedKey&&suppliedKey!==key))return next(new Error('Oda kodu veya yönetici anahtarı hatalı'));socket.uid=a.uid;socket.host=!!suppliedKey&&suppliedKey===key;socket.docs=new Set();socket.cols=[];next()});
io.on('connection',socket=>{
 socket.on('whoami',ack=>{if(typeof ack==='function')ack({host:socket.host});});
 socket.on('db',(m,ack)=>{try{
 const {op,path,filter}=m;if(!/^(game\/state|pages\/[\w-]+|ans\/[\w-]+|players\/[\w-]+|buzz\/[\w-]+|players|pages|ans|buzz)$/.test(path))throw Error('Geçersiz yol');
 if(!socket.host&&(path.startsWith('ans')||(path.startsWith('pages/')&&path!=='pages/'+(state['game/state']?.live||'home'))))throw Error('Yetkisiz');
 if(op==='get')return ack(state[path]??null);
 if(op==='subdoc'){socket.docs.add(path);return ack(state[path]??null)}
 if(op==='subcol'){if(!socket.host&&path!=='players'&&path!=='buzz')throw Error('Yetkisiz');socket.cols.push({path,filter:filter||null});return ack(list(path,filter))}
 if(op==='set'||op==='delete'){
 if(!socket.host&&!(op==='set'&&(path==='players/'+socket.uid||(path.startsWith('buzz/')&&m.data.uid===socket.uid))))throw Error('Yetkisiz');
 if(op==='set'){if(path.startsWith('buzz/')){const g=state['game/state'];if(!g?.open||m.data.r!==g.round||g.locked?.includes(socket.uid)||state[path])throw Error('Buzzer kapalı');m.data.at=Date.now()}state[path]=m.data}else delete state[path];
 if(isQuestionPath(path))scheduleQuestionsSave();
 ack(true);notify();return;
 }throw Error('Geçersiz işlem');
 }catch(e){if(typeof ack==='function')ack({error:e.message})}});
});
async function shutdown(){if(githubSaveTimer){clearTimeout(githubSaveTimer);githubSaveTimer=null;githubSaveChain=githubSaveChain.then(flushQuestions).catch(e=>console.error(e));}await githubSaveChain;server.close(()=>process.exit(0));setTimeout(()=>process.exit(0),7000).unref();}
process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
(async()=>{try{await loadQuestions();}catch(e){console.error('GitHub soru havuzu yüklenemedi:',e.message);console.error('Veri kaybını önlemek için sunucu başlatılmadı. GitHub ayarlarını kontrol edin.');process.exit(1);return;}
 const port=process.env.PORT||3000;server.listen(port,()=>{console.log('Yönetici: http://localhost:'+port+'/?key='+key);console.log('Oyuncu: http://localhost:'+port+'/?room='+room);console.log(githubEnabled?'Soru havuzu GitHub üzerinde kalıcı.':'UYARI: GitHub kalıcılığı etkin değil; GITHUB_TOKEN ve GITHUB_REPO eksik.');});
})();
