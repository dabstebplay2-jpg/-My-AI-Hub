interface MarkdownNode {type:string;value?:string;alt?:string;children?:MarkdownNode[]}
/** Empty list markers must not turn into visible, numbered blank rows. */
export function remarkNonemptyLists(){
  return (tree:MarkdownNode)=>{
    const meaningful=(node:MarkdownNode):boolean=>!!(node.value?.trim()||node.alt?.trim()||node.type==='image'||node.children?.some(meaningful));
    const visit=(node:MarkdownNode)=>{if(!node.children)return;node.children.forEach(visit);node.children=node.children.filter(child=>!['listItem','list'].includes(child.type)||meaningful(child));};
    visit(tree);
  };
}
