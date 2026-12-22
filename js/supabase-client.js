import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js/+esm'

export const projectUrl = 'https://disrkbremsepvyjuvzyv.supabase.co'
export const publishableKey = 'sb_publishable_-zIrCP4TKzbR3qkJqfn9Rg_lYIIKbuk'

export const supabase = createClient(projectUrl, publishableKey)
