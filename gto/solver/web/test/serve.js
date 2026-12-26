// A static server for ../ and nothing else. Used by the tests here.
const http = require("http"), fs = require("fs"), path = require("path"), root = path.join(__dirname, "..");
const type = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".css": "text/css" };
module.exports = () => new Promise(yes => {
  const s = http.createServer((q, r) => { const f = path.join(root, path.normalize(decodeURIComponent(q.url.split("?")[0]))); fs.readFile(f.endsWith("/") ? f + "index.html" : f, (e, b) => { r.writeHead(e ? 404 : 200, { "content-type": type[path.extname(f)] || "text/html" }); r.end(e ? "" : b); }); });
  s.listen(0, "127.0.0.1", () => yes({ url: "http://127.0.0.1:" + s.address().port, close: () => s.close() }));
});
