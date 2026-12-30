import {createOwnerChatAdapter,ownerCommandKeys} from "./chat-adapter.mjs";

// MCP tool contract, deliberately independent of the hosting SDK.
// Not an HTTP listener, OAuth issuer or authentication bypass.
// The transport must verify its audience-bound OAuth grant on EVERY call and
// resolve an owner-bound RPC client server-side. No credential enters tool args.
const uuid = {type:"string",pattern:"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$"};
const v4 = {type:"string",pattern:"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$"};
const controls={request_id:uuid,operation_id:v4,expected_version:{type:"integer",minimum:0,maximum:999}};
const priorities={type:"string",enum:["low","normal","high"]};
const READ="fam:owner:read", WRITE="fam:owner:control";
function spec(name,description,properties,scope){
  return {name,description,inputSchema:{type:"object",properties,required:Object.keys(properties),additionalProperties:false},
    annotations:{readOnlyHint:scope===READ,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    scope};
}
const tools=[
  spec("submit_instruction","Принять обычную формулировку одного из поддерживаемых поручений. Неоднозначные запросы требуют уточнения. Исходный текст не сохраняется.",{instruction:{type:"string",minLength:1,maxLength:200},scope:{type:"string",enum:["FAM_CURRENT"]},idempotency_key:v4},WRITE),
  spec("submit_task","Принять фиксированную команду проверки штаба, юридического анализа, аудита или подготовки изменения интерфейса. Повторять только с прежним UUID. Принятие не означает выполнение.",{command:{type:"string",enum:[...ownerCommandKeys]},scope:{type:"string",enum:["FAM_CURRENT"]},idempotency_key:v4},WRITE),
  spec("get_task","Подтверждённое состояние одного поручения; ссылка на PR только после независимой QA и создания PR.",{request_id:uuid},READ),
  spec("get_boss_report","Краткий подтверждённый доклад по одному поручению, включая PR-ссылку после QA; не сводный отчёт всего штаба.",{request_id:uuid},READ),
  spec("history","До 20 последних поручений и версии управления. Не возвращает исходный текст.",{limit:{type:"integer",minimum:1,maximum:20}},READ),
  spec("pause_task","Приостановить только поручение до захвата Боссом; не останавливает запущенную работу.",controls,WRITE),
  spec("resume_task","Возобновить приостановленное поручение с текущей версией.",controls,WRITE),
  spec("change_priority","Изменить приоритет только ожидающего поручения. Сначала получить текущую версию из истории.",{...controls,priority:priorities},WRITE),
  spec("get_daily_report","Последний подтверждённый обезличенный доклад Босса по действующему штабу.",{},READ)
];
const byName=new Map(tools.map(t=>[t.name,t]));
const clone=x=>JSON.parse(JSON.stringify(x));
export function listOwnerChatMcpTools(){
  // Returned schema objects must never mutate the authoritative registry.
  return tools.map(({scope,...tool})=>clone(tool));
}
const error=code=>({isError:true,content:[{type:"text",text:JSON.stringify({ok:false,code})}]});
export function createOwnerChatMcpDispatcher({resolveOwnerSession,audience,clock=()=>Date.now()}={}){
  if(typeof resolveOwnerSession!=="function"||typeof clock!=="function"||typeof audience!=="string"||!audience.startsWith("https://"))throw Error("verified_transport_required");
  return async function callTool({name,arguments:args,authorization}={}){
    // authorization is supplied by the transport, never by model arguments.
    const tool=byName.get(name);
    if(!tool)return error("tool_not_enabled");
    if(typeof authorization!=="string"||authorization.length>8200||!/^Bearer [A-Za-z0-9._~+\/-]{20,8192}={0,2}$/.test(authorization))return error("authentication_required");
    let session;
    try{session=await resolveOwnerSession(authorization.slice(7));}catch{return error("authentication_unconfirmed");}
    if(!session||session.audience!==audience||!Number.isFinite(session.expiresAt)||session.expiresAt<=clock()||
      session.principalType!=="owner"||!Array.isArray(session.scopes)||!session.scopes.includes(tool.scope)||
      typeof session.ownerRpc!=="function")return error("authorization_denied");
    // All reads/writes are routed through the existing owner's RPC, including
    // the SQL ownership check. No service-role credentials or queue fallback.
    const result=await createOwnerChatAdapter({ownerRpc:session.ownerRpc})(name,args);
    return {isError:!result.ok,content:[{type:"text",text:JSON.stringify(result)}],structuredContent:result};
  };
}
