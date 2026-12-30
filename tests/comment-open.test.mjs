import test from 'node:test';
import assert from 'node:assert/strict';
import { COMMENT_KEY } from '../src/comment-key.mjs';

test('评论直达：只接受五个平台的评论编号', () => {
  for (const k of ['bilibili:322557053361', 'douyin:7724775632686056226', 'channels:15067653043706206840', 'youtube:UgwUjcLld6vLZpGsAHF4AaABAg', 'xhs:6b1ce7b1000000002c03022b']) assert.ok(COMMENT_KEY.test(k), k);
  for (const k of ['x:123456', 'bilibili:1;rm', 'bilibili:', '../etc']) assert.ok(!COMMENT_KEY.test(k), k);
});
