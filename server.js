
const express=require('express'), http=require('http'), {Server}=require('socket.io'), fs=require('fs'), path=require('path'), crypto=require('crypto'), multer=require('multer');
const app=express(), server=http.createServer(app), io=new Server(server);
const dir=process.env.DATA_DIR?path.resolve(process.env.DATA_DIR):path.join(__dirname,'data');fs.mkdirSync(dir,{recursive:true});fs.mkdirSync(path.join(dir,'uploads'),{recursive:true});
const key=process.env.HOST_KEY||crypto.randomBytes(12).toString('hex'), room=(process.env.ROOM_CODE||'MAKARA').toUpperCase();
const file=path.join(dir,'state.json');let state={};try{state=JSON.parse(fs.readFileSync(file))}catch{}
const persist=()=>{fs.writeFileSync(file+'.tmp',JSON.stringify(state));fs.renameSync(file+'.tmp',file)};
app.use('/media',express.static(path.join(dir,'uploads')));
app.use(express.static(path.join(__dirname,'public')));
const upload=multer({dest:path.join(dir,'uploads'),limits:{fileSize:30*1024*1024}});
app.post('/upload', (req,res,next)=>{if(req.query.key!==key)return res.status(403).json({error:'Yetkisiz'});next()},upload.single('file'),(req,res)=>{if(!req.file)return res.status(400).json({error:'Dosya yok'});if(!/^(image|video|audio)\//.test(req.file.mimetype)){fs.unlinkSync(req.file.path);return res.status(400).json({error:'Geçersiz dosya'});}const ext=path.extname(req.file.originalname).replace(/[^.a-zA-Z0-9]/g,'');const target=req.file.path+ext;fs.renameSync(req.file.path,target);res.json({url:'/media/'+path.basename(target)})});
function list(path,filter){return Object.entries(state).filter(([p,d])=>p.split('/')[0]===path&&(!filter||d[filter.field]===filter.value))}
function notify(){for(const socket of io.sockets.sockets.values()){for(const p of socket.docs||[])socket.emit('doc',{path:p,data:state[p]??null});for(const x of socket.cols||[])socket.emit('collection',{...x,items:list(x.path,x.filter)});}}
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
 persist();ack(true);notify();return;
 }throw Error('Geçersiz işlem');
 }catch(e){ack({error:e.message})}});
});
const port=process.env.PORT||3000;server.listen(port,()=>{console.log('Yönetici: http://localhost:'+port+'/?key='+key);console.log('Oyuncu: http://localhost:'+port+'/?room='+room);console.log('İnternette aynı yolları kullanın.')});
