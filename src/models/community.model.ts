import mongoose, { Schema } from 'mongoose';
import { ref } from './helpers.js';

const { model } = mongoose;

// ---------- Community feed (guests staying at the same hotel) ----------
export const POST_TAGS = ['Event', 'Meetup', 'Shared plan', 'Tip'] as const;
const postSchema = new Schema(
  {
    hotelId: { type: String, required: true, index: true },
    hotelName: String,
    author: ref('User'),
    authorName: { type: String, required: true },
    authorAvatar: { type: String, default: '' },
    official: { type: Boolean, default: false },
    room: String,
    text: { type: String, required: true, maxlength: 1000 },
    tag: { type: String, enum: POST_TAGS, required: true },
    when: Date,
    location: { type: String, maxlength: 120 },
    capacity: { type: Number, min: 1, max: 500 },
    image: String,
    likes: [ref('User')],
    going: [ref('User')],
    comments: [new Schema({ author: ref('User'), authorName: String, text: { type: String, maxlength: 500 } }, { timestamps: true })],
  },
  { timestamps: true },
);
export const Post = model('Post', postSchema);
