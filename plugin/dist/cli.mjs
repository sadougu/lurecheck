#!/usr/bin/env node
import {
  main
} from "./chunk-ZHUYEHCG.mjs";
import "./chunk-UY4KXCQ6.mjs";
import "./chunk-3DFVOYZF.mjs";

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
