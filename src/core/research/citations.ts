import {unified} from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';

const markdown=unified().use(remarkParse).use(remarkGfm);
type Node=ReturnType<typeof markdown.parse>['children'][number];

/** Match the renderer's Markdown destinations, including balanced parentheses and references. */
export function readCitations(text:string){
  const tree=markdown.parse(text);
  const urls:string[]=[];
  const prose:string[]=[];
  const definitions=new Map<string,string>();
  const references:string[]=[];
  function visit(node:Node){
    if(node.type==='definition'){
      if(!definitions.has(node.identifier))definitions.set(node.identifier,node.url);
      return;
    }
    if(node.type==='link'||node.type==='image')urls.push(node.url);
    if(node.type==='linkReference'||node.type==='imageReference')references.push(node.identifier);
    if(node.type==='link'||node.type==='linkReference'){
      // Exclude citation numbers and bare URLs, but still validate claims written as link text.
      const label=node.children[0];
      if(node.children.length===1&&label.type==='text'&&(/^\d+$/.test(label.value)||/^https?:\/\//i.test(label.value)))return;
    }
    if('children' in node)node.children.forEach(visit);
    else if('value' in node)prose.push(node.value);
  }
  tree.children.forEach(visit);
  for(const reference of references){
    const url=definitions.get(reference);
    if(url)urls.push(url);
  }
  return {urls:urls.filter(url=>/^https?:\/\//i.test(url)),prose:prose.join('\n')};
}
