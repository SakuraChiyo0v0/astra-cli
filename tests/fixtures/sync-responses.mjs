import {readFileSync} from 'node:fs'
const single = {title:'アイドル YOASOBI', bvid:'BV0000000001'}
globalThis.fetch=async input=>{
 const url=new URL(input)
 const json=data=>Response.json(data)
 if(url.pathname.endsWith('/fav/resource/list')){
  const medias=process.env.SAMPLE?[single]:[]
  return json({code:0,data:{info:{title:'音乐',media_count:medias.length},medias,has_more:false}})
 }
 if(url.pathname.endsWith('/web-interface/view'))return json({code:0,data:{...single,duration:213,pages:[{cid:12,page:1,duration:213}]}})
 if(url.pathname.endsWith('/chat/completions'))return json({choices:[{message:{content:JSON.stringify({kind:'song',confidence:.99,title:'アイドル',artist:'YOASOBI',version:'original'})},finish_reason:'stop'}]})
 if(url.pathname.includes('search'))return json(JSON.parse(readFileSync(new URL('./search-idol.json',import.meta.url))).body)
 throw Error('offline')
}
