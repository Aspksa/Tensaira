/** A small, deliberately text-only Markdown subset for saved model replies. */
const tokens=/`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g;

function inline(text:string,parent:HTMLElement){
 let end=0;
 for(const match of text.matchAll(tokens)){
  const start=match.index??0;
  if(start>end)parent.append(document.createTextNode(text.slice(end,start)));
  const node=document.createElement(match[1]?'code':match[2]?'strong':'em');
  node.textContent=match[1]||match[2]||match[3];parent.append(node);
  end=start+match[0].length;
 }
 if(end<text.length)parent.append(document.createTextNode(text.slice(end)));
}

type Line={kind:'paragraph'|'heading'|'quote'|'bullet'|'number'|'fence'|'empty';body:string;level?:number;start?:number;marker?:string};
function classify(line:string):Line{
 if(!line.trim())return {kind:'empty',body:''};
 const match=line.match(/^ {0,3}(#{1,6})\s+(.+)$/);
 if(match)return {kind:'heading',body:match[2],level:match[1].length};
 const fence=line.match(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/);
 if(fence&&(fence[1][0]==='~'||!fence[2].includes('`')))return {kind:'fence',body:line,marker:fence[1]};
 const quote=line.match(/^ {0,3}> ?(.*)$/);
 if(quote)return {kind:'quote',body:quote[1]};
 const bullet=line.match(/^ {0,3}[-*+]\s+(.+)$/);
 if(bullet)return {kind:'bullet',body:bullet[1]};
 const number=line.match(/^ {0,3}(\d{1,8})[.)]\s+(.+)$/);
 if(number)return {kind:'number',body:number[2],start:Number(number[1])};
 return {kind:'paragraph',body:line};
}

export function paintChatProse(body:string,parent:HTMLElement){
 const text=body.replace(/\r\n?/g,'\n').split('\n');
 const lines=text.map(classify);
 const add=<K extends keyof HTMLElementTagNameMap>(tag:K)=>parent.appendChild(document.createElement(tag));
 for(let i=0;i<lines.length;){
  const first=lines[i++];
  if(first.kind==='empty')continue;
  if(first.kind==='fence'){
   const marker=first.marker!;
   const start=i;
   while(i<lines.length){
    const closing=lines[i];
    if(closing.kind==='fence'&&closing.marker?.[0]===marker[0]&&closing.marker.length>=marker.length&&
      text[i].trim()===closing.marker)break;
    i++;
   }
   const code=add('pre').appendChild(document.createElement('code'));
   code.textContent=text.slice(start,i).join('\n');
   if(i<lines.length)i++;
  }else if(first.kind==='heading'){
   inline(first.body,add((first.level||1)<3?'h3':'h4'));
  }else if(first.kind==='number'||first.kind==='bullet'){
   const list=first.kind==='number'?add('ol'):add('ul');
   if(list instanceof HTMLOListElement&&first.start!==undefined)list.start=first.start;
   inline(first.body,list.appendChild(document.createElement('li')));
   while(lines[i]?.kind===first.kind)inline(lines[i++].body,list.appendChild(document.createElement('li')));
  }else{
   const block=[first.body];
   while(lines[i]?.kind===first.kind)block.push(lines[i++].body);
   inline(block.join('\n'),add(first.kind==='quote'?'blockquote':'p'));
  }
 }
}
