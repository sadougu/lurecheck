#!/usr/bin/env node
import {
  main
} from "./chunk-YFXMMPFX.mjs";
import "./chunk-HQAKQP5M.mjs";
import "./chunk-5YWFGJ62.mjs";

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
