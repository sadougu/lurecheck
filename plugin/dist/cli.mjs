#!/usr/bin/env node
import {
  main
} from "./chunk-N25PZHMH.mjs";
import "./chunk-CSVNZXJK.mjs";
import "./chunk-VJLJSVU2.mjs";

// src/bin.ts
main(process.argv.slice(2)).then(
  (code) => {
    if (code >= 0) process.exitCode = code;
  },
  (err) => {
    console.error(`lurecheck: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
);
