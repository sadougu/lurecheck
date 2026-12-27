#!/usr/bin/env node
import {
  main
} from "./chunk-XD362TKE.mjs";
import "./chunk-JVE6DUYY.mjs";
import "./chunk-POJJPLUJ.mjs";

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
