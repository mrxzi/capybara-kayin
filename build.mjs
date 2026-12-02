import fs from "node:fs";

fs.mkdirSync("dist", { recursive: true });
for (const file of ["index.html", "app.js", "worker.js", "style.css"]) {
  fs.copyFileSync(file, `dist/${file}`);
}
fs.copyFileSync("capybara.py", "dist/capybara.txt");
