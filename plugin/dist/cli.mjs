#!/usr/bin/env node
import {
  main
} from "./chunk-3JXLBZ6R.mjs";
import "./chunk-TFZCXN2N.mjs";
import "./chunk-J4AMW2ZT.mjs";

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
