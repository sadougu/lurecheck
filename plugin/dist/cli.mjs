#!/usr/bin/env node
import {
  main
} from "./chunk-H5INEA75.mjs";
import "./chunk-CP5ZPHWU.mjs";
import "./chunk-WWGODZHU.mjs";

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
