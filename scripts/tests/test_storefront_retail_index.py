import importlib.util
from pathlib import Path
from unittest import TestCase,main
from unittest.mock import patch

spec=importlib.util.spec_from_file_location("retail_index",Path(__file__).resolve().parents[1]/"storefront_retail_index.py")
M=importlib.util.module_from_spec(spec);spec.loader.exec_module(M)
def item(i): return f"00000000-0000-4000-8000-{i:012d}"

class RetailIndexTests(TestCase):
    def test_keyset_retrieval_covers_stock_beyond_first_100_without_private_fields(self):
        def rpc(base,key,name,args):
            first=int(args["p_after"][-12:])+1 if args["p_after"] else 1
            ids=[item(i) for i in range(first,min(first+50,152))]
            if name=="storefront_embedding_page":
                return [{"stock_item_id":i} for i in ids]
            return [{"stock_item_id":i,"source_key":"text","title":"Oil filter","category":"Filters","private_oem":"hidden","unit_price":99} for i in ids if i!=item(151)]
        with patch.object(M,"rpc",rpc):
            docs=M.source_documents("fixture","fixture")
        self.assertEqual(len(docs),150)
        self.assertIn(item(150),docs)
        self.assertNotIn(item(151),docs)
        self.assertEqual(set(docs[item(150)]),{"id","title","category"})
    def test_sync_only_changes_and_deletes_dedicated_retail_documents(self):
        old={item(1):{"id":item(1),"title":"old","category":"Filters"},item(2):{"id":item(2),"title":"removed","category":"Filters"}}
        desired={item(1):{"id":item(1),"title":"new","category":"Filters"},item(150):{"id":item(150),"title":"new","category":"Filters"}}
        with patch.object(M,"request",return_value=M.SETTINGS),patch.object(M,"existing_documents",side_effect=[old,desired]),patch.object(M,"mutate") as mutate:
            result=M.sync("fixture","fixture",desired)
        self.assertEqual(result,{"indexed":2,"updated":2,"removed":1})
        paths=[c.args[3] for c in mutate.call_args_list]
        self.assertEqual(paths,["/indexes/storefront_retail/documents","/indexes/storefront_retail/documents/delete-batch"])
        self.assertEqual(mutate.call_args_list[-1].args[4],[item(2)])
    def test_sync_rejects_unconfirmed_readback(self):
        with patch.object(M,"request",return_value=M.SETTINGS),patch.object(M,"existing_documents",side_effect=[{},{}]),patch.object(M,"mutate"):
            with self.assertRaises(RuntimeError):
                M.sync("fixture","fixture",{item(1):{"id":item(1),"title":"new","category":""}})
if __name__=="__main__":main()
