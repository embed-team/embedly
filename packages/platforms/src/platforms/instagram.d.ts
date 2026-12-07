export interface InstagramMedia {
  id: string;
  shortcode: string;
  product_type?: string;
  taken_at_timestamp?: number;
  owner: {
    username: string;
    full_name?: string;
    profile_pic_url: string;
    is_private?: boolean;
  };
  edge_media_to_caption?: { edges: Array<{ node: { text: string } }> };
  edge_liked_by?: { count: number };
  edge_media_to_comment?: { count: number };
  video_view_count?: number;
  is_video: boolean;
  video_url?: string;
  display_url: string;
  accessibility_caption?: string | null;
  edge_sidecar_to_children?: { edges: Array<{ node: InstagramMedia }> };
}
