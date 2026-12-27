#!/usr/bin/env node
import {
  main
} from "./chunk-GKJ7RWWX.mjs";
import "./chunk-H7EBB47E.mjs";
import "./chunk-SMV4KSL5.mjs";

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
