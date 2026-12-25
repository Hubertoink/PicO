import {copyFileSync,mkdirSync} from "node:fs";
mkdirSync("output",{recursive:true});
copyFileSync("src-tauri/target/release/pico.exe","output/PicO-test.exe");
