const fs = require("fs");
const path = require("path");

const root = process.cwd();
const pagePath = path.join(root, "apps", "web", "app", "page.tsx");
const cssPath = path.join(root, "apps", "web", "app", "globals.css");

function readRequired(file) {
  if (!fs.existsSync(file)) throw new Error(`Ficheiro não encontrado: ${file}\nExecute este script na pasta principal do projeto BaBuLo Play.`);
  return fs.readFileSync(file, "utf8");
}
function replaceOnce(source, before, after, label) {
  const count = source.split(before).length - 1;
  if (count !== 1) throw new Error(`${label}: esperava encontrar exatamente 1 ocorrência, encontrei ${count}. Nenhuma alteração foi gravada.`);
  return source.replace(before, after);
}

let page = readRequired(pagePath);
let css = readRequired(cssPath);

const oldState = "const [authOpen,setAuthOpen]=useState(false),[authMode,setAuthMode]=useState<'login'|'register'|'forgot'|'reset'>('login'),[email,setEmail]=useState(''),[password,setPassword]=useState(''),[stageName,setStageName]=useState(''),[accountRole,setAccountRole]=useState<'LISTENER'|'ARTIST'>('LISTENER'),[authMsg,setAuthMsg]=useState(''),[showPassword,setShowPassword]=useState(false),[twoFactorChallenge,setTwoFactorChallenge]=useState<string|null>(null),[twoFactorCode,setTwoFactorCode]=useState(''),[resetToken,setResetToken]=useState('');";
page = replaceOnce(page, oldState, oldState + "\n const [authBusy,setAuthBusy]=useState(false),[authButtonState,setAuthButtonState]=useState<'idle'|'loading'|'success'|'error'>('idle');", "Estado dos botões");

const oldFunctions = `  async function submitAuth(e:React.FormEvent){
   e.preventDefault();setAuthMsg('');
   try{
    if(authMode==='register'&&registerStep<3){setRegisterStep(s=>s+1);return;}
    if(authMode==='forgot'){const r=await fetch(API+'/api/auth/forgot-password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email})});const d=await r.json();if(!r.ok)throw Error(d.error||'Não foi possível enviar');setAuthMsg(d.message||'Verifica o teu email.');return;}
    if(authMode==='reset'){const r=await fetch(API+'/api/auth/reset-password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:resetToken,password})});const d=await r.json();if(!r.ok)throw Error(d.error||'Não foi possível redefinir');setAuthMsg(d.message||'Palavra-passe alterada.');setAuthMode('login');setPassword('');return;}
    const url=authMode==='login'?'/api/auth/login':'/api/auth/register';
    const body=authMode==='login'?{email,password}:{email,password,role:accountRole,stageName:accountRole==='ARTIST'?stageName:undefined,fullName,birthDate,gender,termsAccepted,marketingEmails,dataSharing};
    const r=await fetch(API+url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const d=await r.json();if(!r.ok)throw Error(d.error||'Não foi possível continuar');
    if(authMode==='register'){setAuthMsg(d.message||'Conta criada. Verifica o teu email.');setAuthMode('login');setRegisterStep(1);setPassword('');return;}
    if(d.requires2FA){setTwoFactorChallenge(d.challenge);setAuthMsg('Confirma o código de 6 dígitos da tua aplicação autenticadora.');return;}await finishLogin(d);
   }catch(err:any){setAuthMsg(err.message)}
  }
 async function verifyLogin2FA(e:React.FormEvent){e.preventDefault();setAuthMsg('');try{const r=await fetch(API+'/api/auth/verify-2fa',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({challenge:twoFactorChallenge,code:twoFactorCode})});const d=await r.json();if(!r.ok)throw Error(d.error||'Código 2FA inválido');await finishLogin(d);}catch(err:any){setAuthMsg(err.message)}}`;

const newFunctions = `  async function submitAuth(e:React.FormEvent){
   e.preventDefault();if(authBusy)return;
   setAuthBusy(true);setAuthButtonState('loading');setAuthMsg('');
   let navigated=false;
   try{
    if(authMode==='register'&&registerStep<3){setRegisterStep(s=>s+1);setAuthButtonState('idle');return;}
    if(authMode==='forgot'){
      const r=await fetch(API+'/api/auth/forgot-password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email})});
      const d=await r.json();if(!r.ok)throw Error(d.error||'Não foi possível enviar');
      setAuthMsg(d.message||'Verifica o teu email.');setAuthButtonState('success');window.setTimeout(()=>setAuthButtonState('idle'),1600);return;
    }
    if(authMode==='reset'){
      const r=await fetch(API+'/api/auth/reset-password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:resetToken,password})});
      const d=await r.json();if(!r.ok)throw Error(d.error||'Não foi possível redefinir');
      setAuthMsg(d.message||'Palavra-passe alterada.');setAuthMode('login');setPassword('');setAuthButtonState('idle');navigated=true;return;
    }
    const url=authMode==='login'?'/api/auth/login':'/api/auth/register';
    const body=authMode==='login'?{email,password}:{email,password,role:accountRole,stageName:accountRole==='ARTIST'?stageName:undefined,fullName,birthDate,gender,termsAccepted,marketingEmails,dataSharing};
    const r=await fetch(API+url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const d=await r.json();if(!r.ok)throw Error(d.error||'Não foi possível continuar');
    if(authMode==='register'){setAuthMsg(d.message||'Conta criada. Verifica o teu email.');setAuthMode('login');setRegisterStep(1);setPassword('');setAuthButtonState('idle');navigated=true;return;}
    if(d.requires2FA){setTwoFactorChallenge(d.challenge);setAuthMsg('Confirma o código de 6 dígitos da tua aplicação autenticadora.');setAuthButtonState('idle');navigated=true;return;}
    await finishLogin(d);setAuthButtonState('idle');navigated=true;
   }catch(err:any){setAuthMsg(err.message||'Ocorreu um erro. Tenta novamente.');setAuthButtonState('error');window.setTimeout(()=>setAuthButtonState('idle'),2200);}
   finally{setAuthBusy(false);if(navigated)setAuthButtonState('idle');}
  }
 async function verifyLogin2FA(e:React.FormEvent){
  e.preventDefault();if(authBusy)return;setAuthBusy(true);setAuthButtonState('loading');setAuthMsg('');
  try{const r=await fetch(API+'/api/auth/verify-2fa',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({challenge:twoFactorChallenge,code:twoFactorCode})});const d=await r.json();if(!r.ok)throw Error(d.error||'Código 2FA inválido');await finishLogin(d);setAuthButtonState('idle');}
  catch(err:any){setAuthMsg(err.message||'Não foi possível validar o código.');setAuthButtonState('error');window.setTimeout(()=>setAuthButtonState('idle'),2200);}
  finally{setAuthBusy(false);}
 }`;
page = replaceOnce(page, oldFunctions, newFunctions, "Processamento do login/cadastro");

const old2faButton = '<button className="primary full">Confirmar 2FA</button></form>';
const new2faButton = `<button className="primary full authSubmitButton" disabled={authBusy}>{authButtonState==='loading'?<><span className="buttonDots" aria-label="A processar"><i/><i/><i/></span> A processar</>:authButtonState==='success'?'✓ Feito':authButtonState==='error'?'✕ Erro':'Confirmar 2FA'}</button></form>`;
page = replaceOnce(page, old2faButton, new2faButton, "Botão de confirmação 2FA");

const oldMainButton = "<button className=\"primary full\">{authMode==='login'?'Entrar':authMode==='register'?(registerStep===3?'Criar conta':'Avançar'):authMode==='forgot'?'Enviar link':'Guardar nova palavra-passe'}</button>";
const newMainButton = `<button className="primary full authSubmitButton" disabled={authBusy}>{authButtonState==='loading'?<><span className="buttonDots" aria-label="A processar"><i/><i/><i/></span> A processar</>:authButtonState==='success'?'✓ Feito':authButtonState==='error'?'✕ Erro':authMode==='login'?'Entrar':authMode==='register'?(registerStep===3?'Criar conta':'Avançar'):authMode==='forgot'?'Enviar link':'Guardar nova palavra-passe'}</button>`;
page = replaceOnce(page, oldMainButton, newMainButton, "Botão principal de autenticação");

page = replaceOnce(page, '<div className="authModal" onMouseDown={e=>e.stopPropagation()}>', '<div className="authModal authModalScrollable" onMouseDown={e=>e.stopPropagation()}>', "Janela de autenticação");

if (!css.includes("/* V10.4.57 — Modal de autenticação adaptável e feedback dos botões */")) {
  css += `\n\n/* V10.4.57 — Modal de autenticação adaptável e feedback dos botões */
.authModalScrollable{max-height:calc(100dvh - 32px);overflow-y:auto;overscroll-behavior:contain;scrollbar-gutter:stable;scrollbar-width:thin;scrollbar-color:#19d995 #11191c}
.authModalScrollable::-webkit-scrollbar{width:9px}
.authModalScrollable::-webkit-scrollbar-track{background:#11191c;border-radius:9px}
.authModalScrollable::-webkit-scrollbar-thumb{background:#19d995;border:2px solid #11191c;border-radius:9px}
.authModalScrollable::-webkit-scrollbar-thumb:hover{background:#35f0ae}
.authSubmitButton{min-height:46px;display:flex;align-items:center;justify-content:center;gap:8px}
.authSubmitButton:disabled{opacity:.82;cursor:wait}
.buttonDots{display:inline-flex;align-items:center;gap:3px;height:1em}
.buttonDots i{display:block;width:5px;height:5px;border-radius:50%;background:currentColor;animation:babuloButtonDot 1s infinite ease-in-out}
.buttonDots i:nth-child(2){animation-delay:.16s}.buttonDots i:nth-child(3){animation-delay:.32s}
@keyframes babuloButtonDot{0%,80%,100%{opacity:.25;transform:translateY(0)}40%{opacity:1;transform:translateY(-3px)}}
@media(max-height:680px){.authModalScrollable{max-height:calc(100dvh - 20px);padding-top:24px;padding-bottom:20px}.authModalScrollable>img{width:112px;margin-bottom:8px}.authModalScrollable h2{margin:6px 0 14px}}
`;
}

const changelog = `# BaBuLo Play V10.4.57 — Feedback de ações e modal responsivo

## Implementado
- Botões principais de autenticação e cadastro mostram três pontos animados enquanto processam.
- Operações concluídas sem navegação mostram confirmação visual (✓ Feito).
- Erros mostram (✕ Erro) e mantêm a mensagem explicativa.
- Bloqueio temporário de duplo clique durante pedidos.
- Modal de login/cadastro com altura máxima adaptada ao ecrã e scroll vertical visível.
- Ajustes de espaço em ecrãs baixos para manter os controlos acessíveis.
- Aplicável a Ouvinte e Artista, incluindo login, cadastro, recuperação de palavra-passe e 2FA.

## Segurança e compatibilidade
- Não altera variáveis de ambiente, base de dados, consentimentos ou fluxo de verificação de e-mail.
- O indicador de sucesso não substitui mensagens da API; mostra apenas quando a operação foi aceite.
`;

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
fs.copyFileSync(pagePath, pagePath + `.backup-${stamp}`);
fs.copyFileSync(cssPath, cssPath + `.backup-${stamp}`);
fs.writeFileSync(pagePath, page, "utf8");
fs.writeFileSync(cssPath, css, "utf8");
fs.writeFileSync(path.join(root, "CHANGELOG-V10.4.57.md"), changelog, "utf8");
console.log("BaBuLo Play V10.4.57 aplicado com sucesso.");
console.log("Ficheiros alterados: apps/web/app/page.tsx, apps/web/app/globals.css e CHANGELOG-V10.4.57.md");
console.log("Foram criadas cópias de segurança dos dois ficheiros originais.");
console.log("Próximo passo: executar npm install (se necessário), testar npm run build e depois Commit + Push no GitHub Desktop.");
