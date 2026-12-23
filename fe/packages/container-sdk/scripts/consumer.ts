// Compiled outside the workspace, without Vite's ambient module declarations.
import { createContainer, createDefaultShell, type ContainerInstance, type CreateContainerOptions } from '@dimina/fe-container-sdk'
import '@dimina/fe-container-sdk/style.css'
import '@dimina/fe-container-sdk/pageFrame'
import '@dimina/fe-container-sdk/pageFrame.css'

const options: CreateContainerOptions = { mount: document.body, shell: createDefaultShell() }
const container: ContainerInstance = createContainer(options)
void container.openApp({ appId: 'example' })

// @ts-expect-error This should fail even if an export accidentally becomes untyped.
container.openApp({ appId: 42 })
