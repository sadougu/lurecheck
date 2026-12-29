#!/usr/bin/env node
import {
  main
} from "./chunk-5ZF5JHGF.mjs";
import "./chunk-MEZHKTXD.mjs";
import "./chunk-CJ5ID7QN.mjs";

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
