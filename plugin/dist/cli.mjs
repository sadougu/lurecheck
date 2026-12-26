#!/usr/bin/env node
import {
  main
} from "./chunk-IP2XE2NF.mjs";
import "./chunk-VZ2ZSWVC.mjs";
import "./chunk-YE462C63.mjs";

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
