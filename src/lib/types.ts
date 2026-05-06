export type MealType = 'Breakfast' | 'Lunch' | 'Dinner' | 'Snack' | 'Drink'

export type ChatRole = 'user' | 'assistant' | 'system' | 'tool'

export interface ChatImagePart {
  type: 'image_url'
  image_url: { url: string }
}

export interface ChatTextPart {
  type: 'text'
  text: string
}

export type ChatContentPart = ChatTextPart | ChatImagePart

export interface ChatMessage {
  id: string
  role: ChatRole
  content: string | ChatContentPart[]
  toolCalls?: ToolCall[]
  toolCallId?: string
  createdAt: number
}

export interface ToolCall {
  id: string
  name: string
  arguments: Record<string, unknown>
}

export interface FoodEntry {
  Id?: number
  /** ISO-ish "YYYY-MM-DD HH:mm:ss" stored in NocoDB DateTime column */
  DateTime: string
  Meal: MealType
  Description: string
  Calories: number
  Protein_g: number
  Carbs_g: number
  Fat_g: number
  AI_Confidence: 'low' | 'medium' | 'high'
  Photos?: NocoAttachment[]
  CreatedAt?: string
  UpdatedAt?: string
}

export interface NocoAttachment {
  url: string
  title?: string
  mimetype?: string
  size?: number
}
