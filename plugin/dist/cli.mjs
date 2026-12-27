#!/usr/bin/env node
import {
  main
} from "./chunk-ECWOMYXN.mjs";
import "./chunk-4Q3B6URN.mjs";
import "./chunk-XZHNKCXW.mjs";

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
