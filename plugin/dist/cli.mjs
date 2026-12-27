#!/usr/bin/env node
import {
  main
} from "./chunk-S7YZRZKK.mjs";
import "./chunk-XNKSSKMG.mjs";
import "./chunk-Z2YLPPNM.mjs";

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
