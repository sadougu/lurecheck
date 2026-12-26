#!/usr/bin/env node
import {
  main
} from "./chunk-Z44XMN33.mjs";
import "./chunk-HU4XZSIW.mjs";
import "./chunk-UITAZQXY.mjs";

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
