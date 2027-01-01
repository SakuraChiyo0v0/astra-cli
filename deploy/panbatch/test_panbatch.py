import ast,unittest,runpy
from pathlib import Path
cli=runpy.run_path(str(Path(__file__).with_name('panbatch')))
tree=ast.parse(Path(__file__).with_name('panbatch.py').read_text('utf8'))
ns={}
for node in ast.walk(tree):
 if isinstance(node,ast.FunctionDef) and node.name in ('safe','send','put','batches'):
  exec(compile(ast.Module([node],[]),'worker','exec'),ns)
class Checks(unittest.TestCase):
 def test_share(self):
  self.assertEqual(cli['parse']('链接：https://pan.baidu.com/s/1test_A?pwd=9aBC')['pwd'],'9aBC')
  with self.assertRaises(SystemExit):cli['parse']('https://example.com/')
 def test_path(self):
  for s in ['..','a/b','','.']:
   with self.assertRaises(ValueError):ns['safe'](s)
 def test_split(self):
  saved={}
  def transfer(a,p):
   if len(a)>8:raise RuntimeError(('/share/transfer',-33))
   for i in a:
    self.assertNotIn(i['server_filename'],saved)
    saved[i['server_filename']]=i
   return {}
  ns.update(report=lambda **kw:None,listing=lambda p:dict(saved),transfer=transfer,time=type('T',(),{'sleep':lambda n:None}))
  a=[dict(server_filename=str(i),size=1,isdir=0) for i in range(137)]
  ns['put'](a,'/test')
  ns['put'](a,'/test')
  self.assertEqual(len(saved),137)
 def test_save_then_download(self):
  import json,tempfile,sys,subprocess,os
  with tempfile.TemporaryDirectory() as tmp:
   job=Path(tmp)/'baidu-jobs'/'test'
   job.mkdir(parents=True)
   (job/'job.json').write_text(json.dumps(dict(folder='test',save_only=True)))
   (job/'files.json').write_text(json.dumps([['/test/a',3,'x']]))
   worker=Path(__file__).with_name('panbatch.py').resolve()
   (Path(tmp)/'requests.py').touch()
   def run():
    subprocess.run([sys.executable,'-B',str(worker),'run','test'],check=True,
      env={**os.environ,'HOME':tmp,'PYTHONPATH':tmp,'PANBATCH_MOUNT':tmp,'PANBATCH_DIRECTORY':'/'})
    return json.loads((job/'state.json').read_text())['stage']
   self.assertEqual(run(),'saved')
   (job/'download').touch()
   (Path(tmp)/'test').mkdir()
   (Path(tmp)/'test/a').write_bytes(b'abc')
   self.assertEqual(run(),'complete')
if __name__=='__main__':unittest.main()
